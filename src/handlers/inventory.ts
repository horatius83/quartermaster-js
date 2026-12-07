import { requireDm } from '../auth/guards.js';
import { headerJson, type Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { characterById, partyNames } from '../repo/characters.js';
import {
  addToInventory,
  carriedWeight,
  inventoryRow,
  inventoryRows,
  packToStash,
  partyStashHeld,
  stepStack,
  takeFromStack,
  type PackRow,
} from '../repo/inventory.js';
import { campaignRuleset } from '../repo/campaigns.js';
import { categories, categoryById, findOrCreateItem, itemByName, SERVICE_SLUG } from '../repo/items.js';
import { logInventory } from '../repo/log.js';
import { lockPurse, postedCoinDelta, purseAfter, sharesPurse } from '../repo/purse.js';
import type { Item } from '../repo/types.js';
import { inventoryView } from '../views/dm/inventory.js';
import { carriedTotal, characterSheet, inventoryBody, inventoryFilters, inventoryRow as inventoryRowView } from '../views/partials/pack.js';

/** Run `fn`, turning a refusal (UserError) into an error toast. */
export async function orFail<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) {
      ctx.htmxFail(e.message);
    }
    throw e;
  }
}

/** Everyone in the party but one, as who a stack can move to. */
async function otherCharacters(ctx: Ctx, exceptId: number) {
  return (await partyNames(ctx)).filter((c) => Number(c.id) !== exceptId);
}

/** A character of the current campaign, or a 404. */
async function characterOr404(ctx: Ctx, id: number) {
  return (await characterById(ctx, id)) ?? (await ctx.abort(404, 'No such character.'));
}

/** A pack stack of the current campaign, or a 404. */
async function packRowOr404(ctx: Ctx, rowId: number): Promise<PackRow> {
  return (await inventoryRow(ctx, rowId)) ?? (await ctx.abort(404, 'That item is no longer in the pack.'));
}

/** The pack's "Total carried", out of band, after a row changed. */
async function carriedOob(ctx: Ctx, characterId: number) {
  const char = await characterOr404(ctx, characterId);
  return carriedTotal(char, await carriedWeight(ctx, characterId));
}

/** Player inventories: the first character's pack. */
export async function dmInventoryIndex(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const first = (await partyNames(ctx))[0];
  if (!first) {
    ctx.flash('Add a character to the party first.');
    ctx.redirect('/dm/party');
  }
  ctx.redirect(`/dm/inventory/${Number(first.id)}`);
}

export async function dmInventory(ctx: Ctx, characterId: number): Promise<void> {
  await requireDm(ctx);
  const char = await characterOr404(ctx, characterId);
  const cat = ctx.getStr('cat', 30);
  const cats = await categories(ctx);
  const shared = await sharesPurse(ctx);

  // The category filter only needs the table body.
  if (ctx.htmxTarget === 'inv-body') {
    ctx.fragment(
      html`${inventoryBody(ctx, { rows: await inventoryRows(ctx, characterId, cat), others: await otherCharacters(ctx, characterId), filtered: cat !== '', shared })}
${inventoryFilters(ctx, { char, cat, categories: cats, oob: true })}`,
    );
  }

  const view = inventoryView(ctx, {
    char,
    characters: await partyNames(ctx),
    rows: await inventoryRows(ctx, characterId, cat),
    cat,
    categories: cats,
    carried: await carriedWeight(ctx, characterId),
    shared,
    showStash: shared || (await partyStashHeld(ctx)),
  });
  await ctx.page(view, `${char.name}’s pack`, 'inventory');
}

/** The item, quantity and notes posted on a give form, finding the item in the catalog or adding it. */
export async function postedGive(ctx: Ctx): Promise<[Item, number, string]> {
  const name = ctx.postStr('item', 150);
  if (name === '') {
    ctx.htmxFail('Type the name of the item to give.');
  }
  // A service has nothing to carry: it's only bought at a store. Checked before a new item goes in the catalog.
  const known = await itemByName(ctx, name, await campaignRuleset(ctx));
  const categoryId = known ? Number(known.category_id) : ctx.postInt('category_id');
  if ((await categoryById(ctx, categoryId))?.slug === SERVICE_SLUG) {
    ctx.htmxFail(`${known?.name ?? name} is a service, which can’t be put in a pack or the stash. Stock it in a store instead.`);
  }
  const item = await findOrCreateItem(ctx, name, categoryId, ctx.postFloat('weight'), parsePrice(ctx.postStr('price', 40)) ?? 0);
  return [item, Math.max(1, ctx.postInt('quantity', 1)), ctx.postStr('notes', 255)];
}

export async function dmInventoryGive(ctx: Ctx, characterId: number): Promise<void> {
  await requireDm(ctx);
  const char = await characterOr404(ctx, characterId);
  const [item, qty, notes] = await postedGive(ctx);
  await ctx.db.transaction(async () => {
    await addToInventory(ctx, characterId, Number(item.id), qty, notes);
    await logInventory(ctx, characterId, 'give', { item: { item_id: Number(item.id), name: item.name }, qty, notes });
  });

  ctx.toast(`Gave ${qty} × ${item.name} to ${char.name}.`);
  ctx.res.set('HX-Trigger-After-Swap', headerJson({ 'qm-reset': { form: '#give-form' } }));
  await inventoryFragmentWithTotal(ctx, characterId);
}

/** Save coin, class and carrying capacity. */
export async function dmInventorySheet(ctx: Ctx, characterId: number): Promise<void> {
  await requireDm(ctx);
  const char = await characterOr404(ctx, characterId);
  // A sheet drawn while the party shared a purse has no coin fields, so its delta is null and the coin stays as it is.
  const delta = postedCoinDelta(ctx);
  const shared = await orFail(ctx, () =>
    ctx.db.transaction(async () => {
      const purse = await lockPurse(ctx, characterId);
      // While the party shares a purse, the coin is the party's (edited on the party stash page), so it's left alone.
      const current = Number(purse.char.coin_cp);
      const coin = purse.shared ? current : purseAfter(current, delta);
      await ctx.db.run('UPDATE characters SET coin_cp = ?, class_label = ?, carry_capacity = ? WHERE id = ?', [
        coin,
        ctx.postStr('class_label', 100),
        Math.max(0, ctx.postFloat('carry_capacity', Number(char.carry_capacity))),
        characterId,
      ]);
      await logInventory(ctx, characterId, 'coin', { coinCp: coin - current });
      return purse.shared;
    }),
  );
  const saved = await characterOr404(ctx, characterId);
  ctx.toast(shared ? `Saved ${saved.name}’s sheet.` : `Saved ${saved.name}’s purse: ${coins(Number(saved.coin_cp))}.`);
  ctx.fragment(html`${characterSheet(ctx, saved, shared)}
${carriedTotal(saved, await carriedWeight(ctx, characterId))}`);
}

/** − or + on a pack's stack. Answers with the row (or nothing, once it's gone) and the new total. */
export async function dmInvQty(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const row = await packRowOr404(ctx, rowId);
  const delta = ctx.postInt('delta') >= 0 ? 1 : -1;
  const newQty = await orFail(ctx, () =>
    ctx.db.transaction(async () => {
      const left = await stepStack(ctx, 'inventory', rowId, delta);
      await logInventory(ctx, Number(row.character_id), 'adjust', { item: row, qty: delta, notes: row.notes });
      return left;
    }),
  );
  const characterId = Number(row.character_id);
  const now = newQty > 0 ? await inventoryRow(ctx, rowId) : null;
  ctx.fragment(html`${
    now ? inventoryRowView(ctx, now, { characters: await otherCharacters(ctx, characterId), shared: await sharesPurse(ctx) }) : ''
  }${await carriedOob(ctx, characterId)}`);
}

export async function dmInvDelete(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const row = await packRowOr404(ctx, rowId);
  await orFail(ctx, () =>
    ctx.db.transaction(async () => {
      const qty = await takeFromStack(ctx, 'inventory', rowId, null);
      await logInventory(ctx, Number(row.character_id), 'remove', { item: row, qty: -qty, notes: row.notes });
    }),
  );
  ctx.toast(`Removed ${row.name}.`);
  ctx.fragment(await carriedOob(ctx, Number(row.character_id)));
}

/** Move a whole stack to another character, or to the party stash. */
export async function dmInvMove(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const row = await packRowOr404(ctx, rowId);
  if (ctx.postStr('to', 10) === 'party') {
    if (!(await sharesPurse(ctx))) {
      ctx.htmxFail('This campaign no longer shares a party stash. Reload the page.');
    }
    const qty = await orFail(ctx, () => packToStash(ctx, row, null));
    ctx.toast(`Moved ${qty} × ${row.name} to the party stash.`);
    ctx.fragment(await carriedOob(ctx, Number(row.character_id)));
  }
  const to = (await characterById(ctx, ctx.postInt('to'))) ?? ctx.htmxFail('Pick who should receive it.');
  if (Number(to.id) === Number(row.character_id)) {
    ctx.htmxFail(`${to.name} already has it.`);
  }
  const from = await characterOr404(ctx, Number(row.character_id));
  const qty = await orFail(ctx, () =>
    ctx.db.transaction(async () => {
      const moved = await takeFromStack(ctx, 'inventory', Number(row.id), null);
      await addToInventory(ctx, Number(to.id), Number(row.item_id), moved, row.notes);
      await logInventory(ctx, Number(from.id), 'move_out', { item: row, qty: -moved, notes: row.notes, detail: 'To ' + to.name });
      await logInventory(ctx, Number(to.id), 'move_in', { item: row, qty: moved, notes: row.notes, detail: 'From ' + from.name });
      return moved;
    }),
  );
  ctx.toast(`Moved ${qty} × ${row.name} to ${to.name}.`);
  ctx.fragment(await carriedOob(ctx, Number(row.character_id)));
}

/** After a give: the whole pack, unfiltered, its filters (reset to All) and the new total. */
async function inventoryFragmentWithTotal(ctx: Ctx, characterId: number): Promise<never> {
  const char = await characterOr404(ctx, characterId);
  ctx.fragment(html`${inventoryBody(ctx, {
    rows: await inventoryRows(ctx, characterId),
    others: await otherCharacters(ctx, characterId),
    filtered: false,
    shared: await sharesPurse(ctx),
  })}
${inventoryFilters(ctx, { char, cat: '', categories: await categories(ctx), oob: true })}
${carriedTotal(char, await carriedWeight(ctx, characterId))}`);
}
