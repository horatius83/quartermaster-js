import { requireDm } from '../auth/guards.js';
import { DbError } from '../db/index.js';
import { headerJson, type Ctx } from '../http/context.js';
import { formList, type FormValue } from '../http/form.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { namedWithNotes, now } from '../lib/text.js';
import { campaignById, campaignId, campaignRuleset, ownerId, rulesetLabel } from '../repo/campaigns.js';
import { partyNames } from '../repo/characters.js';
import { categories, findOrCreateItem } from '../repo/items.js';
import { lockCampaign } from '../repo/purse.js';
import { scrollLevel, SPELL_SUGGEST_MAX, spellSuggestions } from '../repo/spells.js';
import {
  MAX_PRICE_PCT,
  postedStockNotes,
  removeFromOpenCarts,
  removeUnseenFromOpenCarts,
  repriceOpenCart,
  setStockSale,
  STOCK_NOTES_MAX,
  stockPriceChanged,
  stockRow,
  storeAccessIds,
  storeById,
  storePricePcts,
  storesSummary,
  storeStockRows,
  type StockRow,
  type Store,
} from '../repo/stores.js';
import type { Campaign } from '../repo/types.js';
import { stockBody, stockRowView, storesView, storeSwitch } from '../views/dm/stores.js';
import { orFail } from './inventory.js';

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

/** A posted stock count: blank or ∞ is unlimited (null). */
function postedQuantity(ctx: Ctx): number | null {
  const text = ctx.postStr('quantity', 10);
  return text === '' || text === '∞' ? null : Math.max(0, intval(text));
}

/** The first store, A–Z, or a page saying there are none. */
export async function dmStoresIndex(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const first = await ctx.db.val('SELECT id FROM stores WHERE campaign_id = ? ORDER BY name LIMIT 1', [await campaignId(ctx)]);
  if (first != null) {
    ctx.redirect(`/dm/stores/${Number(first)}`);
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
    old: ctx.takeOldInput(),
  });
  await ctx.page(view, 'Stores', 'stores');
}

export async function dmStoreCreate(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const name = ctx.postStr('name', 100);
  if (name === '') {
    // Back to the store page the form was on, not wherever /dm/stores would bounce to.
    const from = await storeById(ctx, ctx.postInt('from'));
    ctx.backWithError(from ? `/dm/stores/${Number(from.id)}` : '/dm/stores', 'Give the store a name.', ['name', 'kind']);
  }
  const { insertId } = await ctx.db.run('INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (?, ?, ?, ?, 0, ?)', [
    await campaignId(ctx),
    name,
    ctx.postStr('kind', 100),
    '',
    now(),
  ]);
  ctx.flash(`${name} is ready for stocking. It stays hidden from players until you open it.`);
  ctx.redirect(`/dm/stores/${insertId}`);
}

export async function dmStore(ctx: Ctx, storeId: number): Promise<void> {
  await requireDm(ctx);
  const store = await storeOr404(ctx, storeId);
  const view = storesView(ctx, {
    stores: await storesSummary(ctx),
    store,
    stock: await storeStockRows(ctx, storeId),
    characters: await partyNames(ctx),
    access: await storeAccessIds(ctx, store),
    pcts: await storePricePcts(ctx, storeId),
    elsewhere: await ctx.db.all('SELECT id, name, ruleset FROM campaigns WHERE owner_user_id = ? AND id <> ? ORDER BY name, id', [
      await ownerId(ctx),
      await campaignId(ctx),
    ]),
    ruleset: await campaignRuleset(ctx),
    categories: await categories(ctx),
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
  await requireDm(ctx);
  const store = await storeOr404(ctx, storeId);
  const name = ctx.postStr('name', 100) || store.name;
  const allIds = (await partyNames(ctx)).map((c) => Number(c.id));
  const chosen = postedPartyChoice(ctx.body, allIds, 'access', await storeAccessIds(ctx, store));
  const pcts = postedPricePcts(ctx.body.pct as FormValue | undefined, allIds, await storePricePcts(ctx, storeId));
  if (pcts === null) {
    ctx.htmxFail(`Write each character’s prices as a percentage from 0 to ${MAX_PRICE_PCT}, like 100 for the usual prices or 120 for a fifth more.`);
  }

  const db = ctx.db;
  await db.transaction(async () => {
    // Everyone ticked = no restriction (so new characters can shop too). Nobody ticked = nobody.
    const restricted = chosen.length < allIds.length;
    await db.run('UPDATE stores SET name = ?, kind = ?, blurb = ?, restricted = ? WHERE id = ?', [
      name,
      ctx.postStr('kind', 100),
      ctx.postStr('blurb', 1000),
      restricted ? 1 : 0,
      storeId,
    ]);
    await db.run('DELETE FROM store_access WHERE store_id = ?', [storeId]);
    if (restricted) {
      for (const cid of chosen) {
        await db.run('INSERT INTO store_access (store_id, character_id) VALUES (?, ?)', [storeId, cid]);
      }
    }
    const before = await storePricePcts(ctx, storeId);
    await db.run('DELETE FROM store_prices WHERE store_id = ?', [storeId]);
    for (const [cid, pct] of pcts) {
      await db.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, ?)', [storeId, cid, pct]);
    }
    // Open carts show the new prices straight away.
    for (const cid of allIds) {
      if ((before.get(cid) ?? 100) !== (pcts.get(cid) ?? 100)) {
        await repriceOpenCart(ctx, storeId, cid);
      }
    }
  });
  if (chosen.length === 0 && allIds.length > 0) {
    ctx.flash('Saved. Nobody is ticked, so no one can shop here.', 'warn');
  } else {
    ctx.flash('Store details saved.');
  }
  ctx.redirect(`/dm/stores/${storeId}`);
}

export async function dmStoreToggle(ctx: Ctx, storeId: number): Promise<void> {
  await requireDm(ctx);
  const store = await storeOr404(ctx, storeId);
  const open = Number(store.is_open) === 1 ? 0 : 1;
  await ctx.db.run('UPDATE stores SET is_open = ? WHERE id = ?', [open, storeId]);
  ctx.toast(open ? `${store.name} is open for business.` : `${store.name} is now hidden from players.`);
  ctx.fragment(storeSwitch(ctx, { ...store, is_open: open }));
}

export async function dmStoreDelete(ctx: Ctx, storeId: number): Promise<void> {
  await requireDm(ctx);
  const store = await storeOr404(ctx, storeId);
  await ctx.db.run('DELETE FROM stores WHERE id = ?', [storeId]);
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
  await requireDm(ctx);
  const store = await storeOr404(ctx, storeId);
  const fromId = await campaignId(ctx);
  const picked = await campaignById(ctx, ctx.postInt('campaign_id'));
  if (!picked || Number(picked.id) === fromId) {
    ctx.flash('Pick another of your campaigns to copy the store to.', 'error');
    ctx.redirect(`/dm/stores/${storeId}`);
  }
  const toId = Number(picked.id);
  const owner = await ownerId(ctx);
  const db = ctx.db;

  let result: [Campaign, boolean, number];
  try {
    result = await db.transaction(async () => {
      // Both campaign rows, lower id first, so neither can be deleted or have its system set under the copy, and two
      // copies the opposite way can't deadlock. The systems are compared from these rows, not the ones read before,
      // since setting a campaign's system locks the same row and changes the items on its shelves.
      const locked = new Map<number, Campaign>();
      for (const id of [Math.min(fromId, toId), Math.max(fromId, toId)]) {
        const row = await lockCampaign(ctx, id);
        if (!row || Number(row.owner_user_id) !== owner) {
          throw new UserError(id === toId ? 'That campaign is gone. Pick another.' : 'This campaign is gone.');
        }
        locked.set(id, row);
      }
      const target = locked.get(toId)!;
      const sameSystem = target.ruleset === locked.get(fromId)!.ruleset;
      const live = await db.one<Store>('SELECT * FROM stores WHERE id = ? AND campaign_id = ?', [store.id, fromId]);
      if (!live) {
        throw new UserError(`${store.name} has closed.`);
      }
      const { insertId: copyId } = await db.run(
        'INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (?, ?, ?, ?, 0, ?)',
        [toId, live.name, live.kind, live.blurb, now()],
      );
      const lines = sameSystem
        ? (
            await db.run(
              `INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity)
               SELECT ?, item_id, notes, price_cp, quantity FROM store_stock WHERE store_id = ?`,
              [copyId, store.id],
            )
          ).changes
        : 0;
      if (lines) {
        await db.run(
          `INSERT INTO stock_on_sale (stock_id, sale_price_cp)
           SELECT copy.id, os.sale_price_cp
             FROM stock_on_sale os
             JOIN store_stock st ON st.id = os.stock_id
             JOIN store_stock copy ON copy.item_id = st.item_id AND copy.notes = st.notes
            WHERE st.store_id = ? AND copy.store_id = ?`,
          [store.id, copyId],
        );
      }
      return [target, sameSystem, lines];
    });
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
  await requireDm(ctx);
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
  const item = await findOrCreateItem(ctx, name, ctx.postInt('category_id'), ctx.postFloat('weight'), price ?? 0);
  price ??= Number(item.price_cp);
  const qty = postedQuantity(ctx);
  // The same item with other notes is a shelf line of its own: a level 1 scroll of each spell.
  const notes = postedStockNotes(ctx);
  const label = namedWithNotes(item.name, notes);

  const existing = await ctx.db.one<{ id: number }>('SELECT id FROM store_stock WHERE store_id = ? AND item_id = ? AND notes = ?', [storeId, item.id, notes]);
  if (existing) {
    const saleGone = await ctx.db.transaction(async () => {
      await ctx.db.run('UPDATE store_stock SET price_cp = ?, quantity = ? WHERE id = ?', [price, qty, existing.id]);
      return stockPriceChanged(ctx, Number(existing.id), price);
    });
    ctx.toast(`Updated ${label} on the shelf.${saleGone ? SALE_PRICE_GONE : ''}`);
  } else {
    await ctx.db.run('INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, ?, ?, ?)', [storeId, item.id, notes, price, qty]);
    ctx.toast(`Stocked ${label}.`);
  }
  ctx.res.set('HX-Trigger-After-Swap', headerJson({ 'qm-reset': { form: '#stock-form' } }));
  ctx.fragment(stockBody(ctx, await storeStockRows(ctx, storeId), await partyNames(ctx)));
}

/** Spells for the stock form's Notes, when the item being stocked is a spell scroll: those a scroll of its level can hold. */
export async function dmStockSpells(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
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
  await requireDm(ctx);
  const row = await stockRowOr404(ctx, stockId);
  const price = parsePrice(ctx.postStr('price', 40)) ?? ctx.htmxFail(PRICE_FORMAT);
  const qty = postedQuantity(ctx);
  // Rows drawn before notes existed post none; keep what the line has.
  const notes = ctx.body.notes !== undefined ? postedStockNotes(ctx) : row.notes;
  const label = namedWithNotes(row.name, notes);
  const db = ctx.db;
  let dropped: number;
  let saleGone = false;
  try {
    dropped = await db.transaction(async () => {
      if (notes === row.notes) {
        await db.run('UPDATE store_stock SET price_cp = ?, quantity = ? WHERE id = ?', [price, qty, stockId]);
        saleGone = await stockPriceChanged(ctx, stockId, price);
        return 0;
      }
      // New notes make it a different thing (another spell on the scroll), so carts don't follow it. Lock the carts
      // holding the old line, so none is sent to the DM while this decides.
      const holders = await db.all<{ status: string }>(
        `SELECT c.status FROM carts c JOIN cart_items ci ON ci.cart_id = c.id
          WHERE c.store_id = ? AND c.status IN ('open','submitted') AND ci.item_id = ? AND ci.notes = ?` + db.forUpdate,
        [row.store_id, row.item_id, row.notes],
      );
      if (holders.some((h) => h.status === 'submitted')) {
        throw new UserError(`A cart waiting on you holds ${namedWithNotes(row.name, row.notes)}. Approve or decline it before changing the notes.`);
      }
      if (await db.val('SELECT 1 FROM store_stock WHERE store_id = ? AND item_id = ? AND notes = ? AND id <> ?', [row.store_id, row.item_id, notes, stockId])) {
        throw new UserError(`${label} is already on the shelf.`);
      }
      await db.run('UPDATE store_stock SET notes = ?, price_cp = ?, quantity = ? WHERE id = ?', [notes, price, qty, stockId]);
      saleGone = await stockPriceChanged(ctx, stockId, price);
      // As when it's pulled from the shelf: open carts drop the old line, and their players add the new one if they want it.
      return removeFromOpenCarts(ctx, Number(row.store_id), Number(row.item_id), row.notes);
    });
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
  ctx.toast(`Saved ${label}: ${coins(price)}, ${qty === null ? 'unlimited' : `${qty} in stock`}.${saleGone ? SALE_PRICE_GONE : ''}${droppedNote(dropped)}`);
  ctx.fragment(stockRowView(ctx, (await stockRowOr404(ctx, stockId)), await partyNames(ctx)));
}

/**
 * Who sees one shelf line: everyone ticked is everyone (characters who join later too), otherwise only those ticked.
 * Characters who no longer see it lose it from their open carts, as when it's pulled from the shelf.
 */
export async function dmStockViewers(ctx: Ctx, stockId: number): Promise<void> {
  await requireDm(ctx);
  const row = await stockRowOr404(ctx, stockId);
  const party = await partyNames(ctx);
  const allIds = party.map((c) => Number(c.id));
  const chosen = postedPartyChoice(ctx.body, allIds, 'viewers', row.viewers);
  const everyone = chosen.length === allIds.length;
  const db = ctx.db;

  const dropped = await db.transaction(async () => {
    await db.run('UPDATE store_stock SET restricted = ? WHERE id = ?', [everyone ? 0 : 1, stockId]);
    await db.run('DELETE FROM stock_viewers WHERE stock_id = ?', [stockId]);
    if (!everyone) {
      for (const cid of chosen) {
        await db.run('INSERT INTO stock_viewers (stock_id, character_id) VALUES (?, ?)', [stockId, cid]);
      }
    }
    return removeUnseenFromOpenCarts(ctx, stockId);
  });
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
  await requireDm(ctx);
  const row = await stockRowOr404(ctx, stockId);
  const onSale = ctx.postStr('on_sale', 1) === '1';
  const priceText = onSale ? ctx.postStr('sale_price', 40) : '';
  const salePrice = priceText === '' ? null : parsePrice(priceText, true);
  if (priceText !== '' && (salePrice === null || salePrice < 0)) {
    ctx.htmxFail(PRICE_FORMAT);
  }
  const db = ctx.db;
  await orFail(ctx, () =>
    db.transaction(async () => {
      // The shelf line stays as read until this is done, so its price can't drop below the sale price meanwhile, and a
      // player adding it to their cart gets the price before or after.
      const live = await db.one<{ price_cp: number }>('SELECT price_cp FROM store_stock WHERE id = ?' + db.forUpdate, [stockId]);
      if (!live) {
        throw new UserError('That item is no longer stocked.');
      }
      if (salePrice !== null && salePrice >= Number(live.price_cp)) {
        throw new UserError(`A sale price has to be lower than the shelf price, ${coins(Number(live.price_cp))}.`);
      }
      await setStockSale(ctx, stockId, onSale, salePrice);
    }),
  );
  const label = namedWithNotes(row.name, row.notes);
  ctx.toast(!onSale ? `${label} is no longer on sale.` : salePrice === null ? `${label} is on sale, at its shelf price.` : `${label} is on sale for ${coins(salePrice)}.`);
  ctx.fragment(stockRowView(ctx, await stockRowOr404(ctx, stockId), await partyNames(ctx)));
}

export async function dmStockDelete(ctx: Ctx, stockId: number): Promise<void> {
  await requireDm(ctx);
  const row = await stockRowOr404(ctx, stockId);
  await ctx.db.run('DELETE FROM store_stock WHERE id = ?', [stockId]);
  // Drop it from any open carts too, so players can't buy it.
  await removeFromOpenCarts(ctx, Number(row.store_id), Number(row.item_id), row.notes);
  ctx.toast(`Pulled ${namedWithNotes(row.name, row.notes)} from the shelf.`);
  ctx.fragment(html``);
}

