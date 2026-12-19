import { DbError } from '../db/index.js';
import { headerJson, type Ctx } from '../http/context.js';
import { formList, type FormValue } from '../http/form.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { namedWithNotes } from '../lib/text.js';
import { campaignById, campaignId, campaignRuleset, otherCampaigns, ownerId, rulesetLabel } from '../repo/campaigns.js';
import { partyNames } from '../repo/characters.js';
import { allTags, categories, categoryById, findOrCreateItem, setCampaignValues } from '../repo/items.js';
import { postedValueChanges, valueChangeNote } from './give-form.js';
import { scrollLevel, SPELL_SUGGEST_MAX, spellSuggestions } from '../repo/spells.js';
import { addStockLine, changeStockLine, pickRandom, RANDOM_STOCK_MAX, randomStockCandidates, STOCK_QUANTITY_MAX, copyStore, createStore, deleteStockLine, deleteStore, firstStoreId, lockStockPrice, MAX_PRICE_PCT, postedStockNotes, removeFromOpenCarts, saveStore, setStockSale, setStockViewers, setStoreOpen, STOCK_NOTES_MAX, stockLineAt, type StockCandidate, type StockRow, stockRow, type Store, storeAccessIds, storeById, storePricePcts, storesSummary, storeStockRows } from '../repo/stores.js';
import type { Campaign } from '../repo/types.js';
import { stockBody, stockRowView, storesView, storeSwitch } from '../views/dm/stores.js';

const PRICE_FORMAT = 'Write prices like “15 gp”, “5 sp” or “1 gp 5 sp”.';

/** The whole number text starts with (and its sign), else 0: "90%" is 90, "" is 0. */
const intval = (text: string) => parseInt(text, 10) || 0;

async function storeOr404(ctx: Ctx, id: number): Promise<Store> {
  return (await storeById(ctx, id)) ?? (await ctx.abort(404, 'No such store.'));
}

async function stockRowOr404(ctx: Ctx, id: number): Promise<StockRow> {
  return (await stockRow(ctx, id)) ?? (await ctx.abort(404, 'That item is no longer stocked.'));
}

/** " Taken out of 2 open carts." after a change that dropped a line from players' carts, or nothing. */
function droppedNote(dropped: number): string {
  return dropped ? ` Taken out of ${dropped === 1 ? 'an open cart' : `${dropped} open carts`}.` : '';
}

/** What a price change adds to its toast when it ended the line's sale price. */
const SALE_PRICE_GONE = ' Its sale price wasn’t lower than that, so it was cleared.';

/** A posted stock count: blank or ∞ is unlimited (null). One too big for the column is refused with a toast. */
function postedQuantity(ctx: Ctx): number | null {
  const text = ctx.postStr('quantity', 10);
  if (text === '' || text === '∞') return null;
  const qty = Math.max(0, intval(text));
  if (qty > STOCK_QUANTITY_MAX) {
    ctx.htmxFail(`Stock at most ${STOCK_QUANTITY_MAX.toLocaleString('en-US')} of a thing, or leave the count blank for unlimited.`);
  }
  return qty;
}

/** The first store, A–Z, or a page saying there are none. */
export async function dmStoresIndex(ctx: Ctx): Promise<void> {
  const first = await firstStoreId(ctx);
  if (first !== null) {
    ctx.redirect(`/dm/stores/${first}`);
  }
  const view = storesView(ctx, {
    stores: [],
    store: null,
    stock: [],
    characters: [],
    access: null,
    pcts: new Map(),
    elsewhere: [],
    ruleset: await campaignRuleset(ctx),
    categories: [],
    tags: [],
    old: ctx.takeOldInput(),
  });
  await ctx.page(view, 'Stores', 'stores');
}

export async function dmStoreCreate(ctx: Ctx): Promise<void> {
  const name = ctx.postStr('name', 100);
  if (name === '') {
    // Back to the store page the form was on, not wherever /dm/stores would bounce to.
    const from = await storeById(ctx, ctx.postInt('from'));
    ctx.backWithError(from ? `/dm/stores/${Number(from.id)}` : '/dm/stores', 'Give the store a name.', ['name', 'kind']);
  }
  const insertId = await createStore(ctx, name, ctx.postStr('kind', 100));
  ctx.flash(`${name} is ready for stocking. It stays hidden from players until you open it.`);
  ctx.redirect(`/dm/stores/${insertId}`);
}

export async function dmStore(ctx: Ctx, storeId: number): Promise<void> {
  const store = await storeOr404(ctx, storeId);
  const view = storesView(ctx, {
    stores: await storesSummary(ctx),
    store,
    stock: await storeStockRows(ctx, storeId),
    characters: await partyNames(ctx),
    access: await storeAccessIds(ctx, store),
    pcts: await storePricePcts(ctx, storeId),
    elsewhere: await otherCampaigns(ctx),
    ruleset: await campaignRuleset(ctx),
    categories: await categories(ctx),
    tags: await allTags(ctx),
    old: ctx.takeOldInput(),
  });
  await ctx.page(view, store.name, 'stores');
}

/**
 * The price shares posted for the party, by character id, with 100% and blanks left out. Characters the page didn't
 * show (it predates them) keep `current`'s share. Null if one isn't a percentage.
 */
export function postedPricePcts(posted: FormValue | undefined, characterIds: number[], current: Map<number, number>): Map<number, number> | null {
  if (posted === undefined) {
    return current;
  }
  if (typeof posted !== 'object') {
    return null;
  }
  const pcts = new Map<number, number>();
  for (const cid of characterIds) {
    const value = posted[String(cid)];
    if (value === undefined) {
      const kept = current.get(cid);
      if (kept !== undefined) pcts.set(cid, kept);
      continue;
    }
    if (typeof value !== 'string') {
      return null;
    }
    const text = value.replaceAll('%', '').trim();
    if (text === '') {
      continue;
    }
    if (!/^\d+$/.test(text) || Number(text) > MAX_PRICE_PCT) {
      return null;
    }
    if (Number(text) !== 100) {
      pcts.set(cid, Number(text));
    }
  }
  return pcts;
}

/**
 * Who a list of the party's names with ticks ("Who can shop here", a shelf line's "Seen by") leaves ticked, as ids.
 * The list posts `<field>[]` for the ticked and `<field>_shown[]` for every name it showed. A character it didn't show (who
 * joined after the page was drawn) keeps what they had: in if `current` is null (everyone), else if in `current`. Pages
 * drawn before `<field>_shown` existed showed everyone.
 */
export function postedPartyChoice(body: Record<string, unknown>, allIds: number[], field: string, current: number[] | null): number[] {
  const ticked = formList(body[field]).map(intval);
  const shownField = body[`${field}_shown`];
  const shown = shownField !== undefined ? formList(shownField).map(intval) : allIds;
  return allIds.filter((cid) => (shown.includes(cid) ? ticked.includes(cid) : current === null || current.includes(cid)));
}

export async function dmStoreUpdate(ctx: Ctx, storeId: number): Promise<void> {
  const store = await storeOr404(ctx, storeId);
  const name = ctx.postStr('name', 100) || store.name;
  const allIds = (await partyNames(ctx)).map((c) => Number(c.id));
  const chosen = postedPartyChoice(ctx.body, allIds, 'access', await storeAccessIds(ctx, store));
  const pcts = postedPricePcts(ctx.body.pct as FormValue | undefined, allIds, await storePricePcts(ctx, storeId));
  if (pcts === null) {
    ctx.htmxFail(`Write each character’s prices as a percentage from 0 to ${MAX_PRICE_PCT}, like 100 for the usual prices or 120 for a fifth more.`);
  }

  const details = { name, kind: ctx.postStr('kind', 100), blurb: ctx.postStr('blurb', 1000) };
  await ctx.db.transaction(() => saveStore(ctx, storeId, details, allIds, chosen, pcts));
  if (chosen.length === 0 && allIds.length > 0) {
    ctx.flash('Saved. Nobody is ticked, so no one can shop here.', 'warn');
  } else {
    ctx.flash('Store details saved.');
  }
  ctx.redirect(`/dm/stores/${storeId}`);
}

export async function dmStoreToggle(ctx: Ctx, storeId: number): Promise<void> {
  const store = await storeOr404(ctx, storeId);
  // What the checkbox says now, not a flip, so a second tab showing it out of date can't undo the first.
  const open = ctx.postStr('is_open', 1) === '1' ? 1 : 0;
  await setStoreOpen(ctx, storeId, open === 1);
  ctx.toast(open ? `${store.name} is open for business.` : `${store.name} is now hidden from players.`);
  ctx.fragment(storeSwitch(ctx, { ...store, is_open: open }));
}

export async function dmStoreDelete(ctx: Ctx, storeId: number): Promise<void> {
  const store = await storeOr404(ctx, storeId);
  await deleteStore(ctx, storeId);
  ctx.flash(`${store.name} has closed its doors for good.`);
  ctx.redirect('/dm/stores');
}

/**
 * Copy a store into another of this DM's campaigns; this one stays as it is. A campaign playing the same system gets
 * its shelves too, with the same prices, stock counts and sales. One playing another system can't use these items, so it gets
 * the store's name, kind and note with empty shelves. Either way the copy starts hidden, open to that whole party, for
 * the DM to say who shops there before opening it. Carts, who can shop here, what each character pays and who sees
 * each shelf line belong to this party, so they aren't copied: the copy and its shelves start unrestricted, at 100% for
 * everyone.
 */
export async function dmStoreCopy(ctx: Ctx, storeId: number): Promise<void> {
  const store = await storeOr404(ctx, storeId);
  const fromId = await campaignId(ctx);
  const picked = await campaignById(ctx, ctx.postInt('campaign_id'));
  if (!picked || Number(picked.id) === fromId) {
    ctx.flash('Pick another of your campaigns to copy the store to.', 'error');
    ctx.redirect(`/dm/stores/${storeId}`);
  }
  const toId = Number(picked.id);
  const owner = await ownerId(ctx);

  let result: [Campaign, boolean, number];
  try {
    result = await ctx.db.transaction(() => copyStore(ctx, store, fromId, toId, owner));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    ctx.flash(e.message, 'error');
    ctx.redirect((await storeById(ctx, storeId)) ? `/dm/stores/${storeId}` : '/dm/stores');
  }

  const [target, sameSystem, lines] = result;
  ctx.flash(
    sameSystem
      ? `Copied ${store.name} to ${target.name}${lines ? ', shelves and all' : ''}. It’s hidden there until you open it.`
      : `${target.name} plays ${rulesetLabel(target.ruleset)}, so these shelves can’t go there. ` +
          `It has an empty ${store.name} of its own now, hidden until you stock and open it.`,
  );
  ctx.redirect(`/dm/stores/${storeId}`);
}

export async function dmStockAdd(ctx: Ctx, storeId: number): Promise<void> {
  await storeOr404(ctx, storeId);
  const name = ctx.postStr('item', 150);
  if (name === '') {
    ctx.htmxFail('Type the name of an item to stock.');
  }
  const priceText = ctx.postStr('price', 40);
  let price = parsePrice(priceText);
  if (priceText !== '' && price === null) {
    ctx.htmxFail(PRICE_FORMAT);
  }
  // Before the item is looked up: a refused count mustn't leave a new item in the catalog.
  const qty = postedQuantity(ctx);
  const { item, created } = await findOrCreateItem(ctx, name, ctx.postInt('category_id'), ctx.postFloat('weight'), price ?? 0);
  price ??= Number(item.price_cp);
  // The price is the shelf's own, but a Weight changed for an item the catalog has is the campaign's from now on, once
  // it's on the shelf.
  const changes = created ? {} : postedValueChanges(ctx, item, { price: false });
  const campaign = await campaignId(ctx);
  const applyChanges = () => (Object.keys(changes).length ? setCampaignValues(ctx, campaign, item, changes) : Promise.resolve());
  const changed = valueChangeNote(item.name, changes);
  // The same item with other notes is a shelf line of its own: a level 1 scroll of each spell.
  const notes = postedStockNotes(ctx);
  const label = namedWithNotes(item.name, notes);

  const existing = await stockLineAt(ctx, storeId, Number(item.id), notes);
  if (existing) {
    // The same notes as it has, so its price and count change in place.
    const { saleGone } = await ctx.db.transaction(async () => {
      const result = await changeStockLine(ctx, { ...existing, store_id: storeId, item_id: Number(item.id), notes, name: item.name }, notes, price, qty);
      await applyChanges();
      return result;
    });
    ctx.toast(`Updated ${label} on the shelf.${saleGone ? SALE_PRICE_GONE : ''}${changed ? ' ' + changed : ''}`);
  } else {
    await ctx.db.transaction(async () => {
      await addStockLine(ctx, storeId, Number(item.id), notes, price, qty);
      await applyChanges();
    });
    ctx.toast(`Stocked ${label}.${changed ? ' ' + changed : ''}`);
  }
  ctx.res.set('HX-Trigger-After-Swap', headerJson({ 'qm-reset': { form: '#stock-form' } }));
  ctx.fragment(stockBody(ctx, await storeStockRows(ctx, storeId), await partyNames(ctx)));
}

/** How many names a random fill's toast lists before it says "and N more". */
const TOAST_NAMES_MAX = 8;

/** "Alice, Bob and Cleo"; past `max` names, "Alice, Bob and 3 more". */
function andList(names: string[], max = TOAST_NAMES_MAX): string {
  if (names.length > max) {
    return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
  }
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** A posted price limit for a random fill: blank is none, else a price (null for one that isn't). */
function postedPriceLimit(ctx: Ctx, key: string): number | null | undefined {
  const text = ctx.postStr(key, 40);
  if (text === '') return undefined;
  const cp = parsePrice(text, true);
  return cp === null || cp < 0 ? null : cp;
}

/**
 * Stock a handful of catalog items picked at random: of one category (any but services if none), optionally carrying a
 * tag, priced between the lowest and highest cost given. Items the store already stocks are left out, so filling twice
 * adds new things. Each goes on the shelf at its catalog price, with the count given (blank for unlimited).
 */
export async function dmStockRandom(ctx: Ctx, storeId: number): Promise<void> {
  await storeOr404(ctx, storeId);
  const count = ctx.postInt('count', 0);
  if (count < 1 || count > RANDOM_STOCK_MAX) {
    ctx.htmxFail(`Pick how many items to stock, from 1 to ${RANDOM_STOCK_MAX}.`);
  }
  const minCp = postedPriceLimit(ctx, 'min_price');
  const maxCp = postedPriceLimit(ctx, 'max_price');
  if (minCp === null || maxCp === null) {
    ctx.htmxFail(`Write costs like “15 gp”, “5 sp” or “1 gp 5 sp”, or leave them blank.`);
  }
  if (minCp !== undefined && maxCp !== undefined && minCp > maxCp) {
    ctx.htmxFail('The lowest cost is more than the highest.');
  }
  // Blank is any type; an id that names no category (a page from before one was removed) is refused, not read as any.
  const category = ctx.postStr('category_id', 20) === '' ? null : ((await categoryById(ctx, ctx.postInt('category_id'))) ?? ctx.htmxFail('That type of item no longer exists. Reload the page and pick another.'));
  const tag = ctx.postStr('tag', 30).toLowerCase();
  const qty = postedQuantity(ctx);

  const filter = { categoryId: category ? Number(category.id) : null, tag, minCp: minCp ?? null, maxCp: maxCp ?? null };
  let picked: StockCandidate[];
  try {
    picked = await ctx.db.transaction(async () => {
      const chosen = pickRandom(await randomStockCandidates(ctx, storeId, filter), count);
      for (const item of chosen) {
        await addStockLine(ctx, storeId, Number(item.id), '', Number(item.price_cp), qty);
      }
      return chosen;
    });
  } catch (e) {
    // Another save stocked one of the picks just now (MySQL reads the shelf without locking it). Nothing was added.
    if (e instanceof DbError && e.isDuplicate) {
      ctx.htmxFail('The shelves changed while these were picked, so nothing was added. Try again.');
    }
    throw e;
  }
  if (picked.length === 0) {
    ctx.htmxFail('Nothing in the catalog matches that, apart from what’s already on the shelf.');
  }
  const names = andList(picked.map((i) => i.name).sort((a, b) => a.localeCompare(b)));
  const short = picked.length < count ? ` Only ${picked.length === 1 ? 'one item matches that isn’t' : `${picked.length} items match that aren’t`} on the shelf already.` : '';
  ctx.toast(`Stocked ${names}.${short}`, short ? 'warn' : 'ok');
  ctx.fragment(stockBody(ctx, await storeStockRows(ctx, storeId), await partyNames(ctx)));
}

/** Spells for the stock form's Notes, when the item being stocked is a spell scroll: those a scroll of its level can hold. */
export async function dmStockSpells(ctx: Ctx): Promise<void> {
  const level = scrollLevel(ctx.getStr('item', 150));
  if (level === null) {
    ctx.fragment(html``);
  }
  const spells = spellSuggestions(await campaignRuleset(ctx), level, ctx.getStr('notes', STOCK_NOTES_MAX));
  const more = spells.length - SPELL_SUGGEST_MAX;
  // Picked, a spell fills Notes as it will be saved: with a straight apostrophe (see postedStockNotes()).
  ctx.fragment(html`${spells
    .slice(0, SPELL_SUGGEST_MAX)
    .map(
      ([name, note]) =>
        html`<li role="option" class="suggest-opt" aria-selected="false" data-value="${name.replaceAll('’', "'")}"><span class="suggest-name">${name}</span><span class="suggest-meta">${note}</span></li>`,
    )}${more > 0 ? html`<li class="suggest-foot" role="presentation">${`${more} more ${more === 1 ? 'fits' : 'fit'}. Type more of the name to find it.`}</li>` : ''}`);
}

/** Inline edit of notes / price / quantity on one shelf row. */
export async function dmStockUpdate(ctx: Ctx, stockId: number): Promise<void> {
  const row = await stockRowOr404(ctx, stockId);
  const price = parsePrice(ctx.postStr('price', 40)) ?? ctx.htmxFail(PRICE_FORMAT);
  const qty = postedQuantity(ctx);
  // Rows drawn before notes existed post none; keep what the line has.
  const notes = ctx.body.notes !== undefined ? postedStockNotes(ctx) : row.notes;
  const label = namedWithNotes(row.name, notes);
  let changed: { dropped: number; saleGone: boolean };
  try {
    changed = await ctx.db.transaction(() => changeStockLine(ctx, row, notes, price, qty));
  } catch (e) {
    // Another save gave a line of this item the same notes just now.
    if (e instanceof DbError && e.isDuplicate) {
      ctx.htmxFail(`${label} is already on the shelf.`);
    }
    if (e instanceof UserError) {
      ctx.htmxFail(e.message);
    }
    throw e;
  }
  const { dropped, saleGone } = changed;
  ctx.toast(`Saved ${label}: ${coins(price)}, ${qty === null ? 'unlimited' : `${qty} in stock`}.${saleGone ? SALE_PRICE_GONE : ''}${droppedNote(dropped)}`);
  ctx.fragment(stockRowView(ctx, (await stockRowOr404(ctx, stockId)), await partyNames(ctx)));
}

/**
 * Who sees one shelf line: everyone ticked is everyone (characters who join later too), otherwise only those ticked.
 * Characters who no longer see it lose it from their open carts, as when it's pulled from the shelf.
 */
export async function dmStockViewers(ctx: Ctx, stockId: number): Promise<void> {
  const row = await stockRowOr404(ctx, stockId);
  const party = await partyNames(ctx);
  const allIds = party.map((c) => Number(c.id));
  const chosen = postedPartyChoice(ctx.body, allIds, 'viewers', row.viewers);
  const everyone = chosen.length === allIds.length;

  const dropped = await ctx.db.transaction(() => setStockViewers(ctx, stockId, everyone, chosen));
  const label = namedWithNotes(row.name, row.notes);
  const names = party.filter((c) => chosen.includes(Number(c.id))).map((c) => c.name);
  const said = everyone ? `Everyone can see ${label}.` : chosen.length === 0 ? `${label} is hidden from every player.` : `Only ${names.join(', ')} can see ${label}.`;
  ctx.toast(said + droppedNote(dropped));
  ctx.fragment(stockRowView(ctx, await stockRowOr404(ctx, stockId), party, true));
}

/**
 * Put a shelf line on sale, so players see it first in the shop, or take it off. A sale price has to undercut the shelf
 * price; without one the line is featured at its shelf price.
 */
export async function dmStockSale(ctx: Ctx, stockId: number): Promise<void> {
  const row = await stockRowOr404(ctx, stockId);
  const onSale = ctx.postStr('on_sale', 1) === '1';
  const priceText = onSale ? ctx.postStr('sale_price', 40) : '';
  const salePrice = priceText === '' ? null : parsePrice(priceText, true);
  if (priceText !== '' && (salePrice === null || salePrice < 0)) {
    ctx.htmxFail(PRICE_FORMAT);
  }
  await ctx.db.transaction(async () => {
    // The shelf line stays as read until this is done, so its price can't drop below the sale price meanwhile, and a
    // player adding it to their cart gets the price before or after.
    const shelfPrice = await lockStockPrice(ctx, stockId);
    if (shelfPrice === null) {
      throw new UserError('That item is no longer stocked.');
    }
    if (salePrice !== null && salePrice >= shelfPrice) {
      throw new UserError(`A sale price has to be lower than the shelf price, ${coins(shelfPrice)}.`);
    }
    await setStockSale(ctx, stockId, onSale, salePrice);
  });
  const label = namedWithNotes(row.name, row.notes);
  ctx.toast(!onSale ? `${label} is no longer on sale.` : salePrice === null ? `${label} is on sale, at its shelf price.` : `${label} is on sale for ${coins(salePrice)}.`);
  ctx.fragment(stockRowView(ctx, await stockRowOr404(ctx, stockId), await partyNames(ctx)));
}

export async function dmStockDelete(ctx: Ctx, stockId: number): Promise<void> {
  const row = await stockRowOr404(ctx, stockId);
  await deleteStockLine(ctx, stockId);
  // Drop it from any open carts too, so players can't buy it.
  await removeFromOpenCarts(ctx, Number(row.store_id), Number(row.item_id), row.notes);
  ctx.toast(`Pulled ${namedWithNotes(row.name, row.notes)} from the shelf.`);
  ctx.fragment(html``);
}

