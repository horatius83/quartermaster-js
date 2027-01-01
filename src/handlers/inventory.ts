import type { Ctx } from '../http/context.js';
import { formList } from '../http/form.js';
import { html } from '../lib/html.js';
import { coins } from '../lib/money.js';
import { characterById, packViewerIds, partyNames, playerNames, saveCharacterSheet, setPackAccess } from '../repo/characters.js';
import { campaignPacksOpen, currentCampaign } from '../repo/campaigns.js';
import {
  addToInventory,
  landedAs,
  carriedWeight,
  inventoryRow,
  inventoryRows,
  packToPack,
  packToStash,
  partyStashHeld,
  stepPack,
  takeFromStack,
  type PackRow,
} from '../repo/inventory.js';
import { categories } from '../repo/items.js';
import { logInventory } from '../repo/log.js';
import type { PackAccess } from '../repo/types.js';
import { lockPurse, postedCoinDelta, purseAfter, sharesPurse } from '../repo/purse.js';
import { inventoryView } from '../views/dm/inventory.js';
import { carriedTotal, characterSheet, inventoryBody, inventoryFilters, inventoryRow as inventoryRowView } from '../views/partials/pack.js';
import { applyGiveChanges, postedGive } from './give-form.js';

/** Everyone in the party but one, as who a stack can move to. */
async function otherCharacters(ctx: Ctx, exceptId: number) {
  return (await partyNames(ctx)).filter((c) => Number(c.id) !== exceptId);
}

/** The party's players but this character's own, as who can be shown its pack. */
async function otherPlayers(ctx: Ctx, exceptId: number) {
  return (await playerNames(ctx)).filter((c) => Number(c.id) !== exceptId);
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
  const first = (await partyNames(ctx))[0];
  if (!first) {
    ctx.flash('Add a character to the party first.');
    ctx.redirect('/dm/party');
  }
  ctx.redirect(`/dm/inventory/${Number(first.id)}`);
}

export async function dmInventory(ctx: Ctx, characterId: number): Promise<void> {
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
    viewers: await packViewerIds(ctx, characterId),
    players: await otherPlayers(ctx, characterId),
    packsOpen: campaignPacksOpen(await currentCampaign(ctx)),
  });
  await ctx.page(view, `${char.name}’s pack`, 'inventory');
}

export async function dmInventoryGive(ctx: Ctx, characterId: number): Promise<void> {
  const char = await characterOr404(ctx, characterId);
  const give = await postedGive(ctx);
  const { item, qty, notes, note } = give;
  const landed = await ctx.transaction(async (ctx) => {
    await applyGiveChanges(ctx, give);
    const landed = await addToInventory(ctx, characterId, Number(item.id), qty, notes);
    await logInventory(ctx, characterId, 'give', { item: landed, qty: landed.qty, notes, detail: landedAs(landed) });
    return landed;
  });

  ctx.toast(`Gave ${landed.qty} × ${landed.name} to ${char.name}.${note ? ' ' + note : ''}`);
  ctx.trigger('qm-reset', { form: '#give-form' });
  await inventoryFragmentWithTotal(ctx, characterId);
}

/** Save coin, class and carrying capacity. */
export async function dmInventorySheet(ctx: Ctx, characterId: number): Promise<void> {
  const char = await characterOr404(ctx, characterId);
  // A sheet drawn while the party shared a purse has no coin fields, so its delta is null and the coin stays as it is.
  const delta = postedCoinDelta(ctx);
  const shared = await ctx.transaction(async (ctx) => {
    const purse = await lockPurse(ctx, characterId);
    // While the party shares a purse, the coin is the party's (edited on the party stash page), so it's left alone.
    const current = Number(purse.char.coin_cp);
    const coin = purse.shared ? current : purseAfter(current, delta);
    await saveCharacterSheet(ctx, characterId, {
      coinCp: coin,
      classLabel: ctx.postStr('class_label', 100),
      carryCapacity: Math.max(0, ctx.postFloat('carry_capacity', Number(char.carry_capacity))),
    });
    await logInventory(ctx, characterId, 'coin', { coinCp: coin - current });
    return purse.shared;
  });
  const saved = await characterOr404(ctx, characterId);
  ctx.toast(shared ? `Saved ${saved.name}’s sheet.` : `Saved ${saved.name}’s purse: ${coins(Number(saved.coin_cp))}.`);
  ctx.fragment(html`${characterSheet(ctx, saved, shared)}
${carriedTotal(saved, await carriedWeight(ctx, characterId))}`);
}

/** Set who sees a character's pack on their Party page: as the campaign is set, every player, or the ones ticked. */
export async function dmInventoryViewers(ctx: Ctx, characterId: number): Promise<void> {
  const char = await characterOr404(ctx, characterId);
  const posted = ctx.postStr('access', 10);
  const access = (['campaign', 'everyone', 'chosen'] as const).find((a): a is PackAccess => a === posted);
  if (!access) {
    ctx.flash('Pick who can see this pack.', 'error');
    ctx.redirect(`/dm/inventory/${characterId}`);
  }
  const ticked = new Set(formList(ctx.body.viewers));
  const viewers = (await otherPlayers(ctx, characterId)).filter((c) => ticked.has(String(c.id)));
  await ctx.transaction((ctx) => setPackAccess(ctx, characterId, access, viewers.map((c) => Number(c.id))));
  if (access === 'campaign') {
    ctx.flash(`${char.name}’s pack now follows the campaign’s setting.`);
  } else if (access === 'everyone') {
    ctx.flash(`Every player can now see ${char.name}’s pack, under Party.`);
  } else if (viewers.length === 0) {
    ctx.flash(`Saved. Nobody is ticked, so no other player sees ${char.name}’s pack.`, 'warn');
  } else {
    ctx.flash(`Only ${viewers.map((c) => c.name).join(', ')} can now see ${char.name}’s pack, under Party.`);
  }
  ctx.redirect(`/dm/inventory/${characterId}`);
}

/** − or + on a pack's stack, by as many as were tapped. Answers with the row (or nothing, once it's gone) and the new total. */
export async function dmInvQty(ctx: Ctx, rowId: number): Promise<void> {
  const row = await packRowOr404(ctx, rowId);
  const delta = ctx.postDelta() ?? ctx.htmxFail('Change the count by a whole number.');
  const newQty = await stepPack(ctx, row, delta);
  const characterId = Number(row.character_id);
  const now = newQty > 0 ? await inventoryRow(ctx, rowId) : null;
  ctx.fragment(html`${
    now ? inventoryRowView(ctx, now, { characters: await otherCharacters(ctx, characterId), shared: await sharesPurse(ctx) }) : ''
  }${await carriedOob(ctx, characterId)}`);
}

export async function dmInvDelete(ctx: Ctx, rowId: number): Promise<void> {
  const row = await packRowOr404(ctx, rowId);
  await ctx.transaction(async (ctx) => {
    const qty = await takeFromStack(ctx, 'inventory', rowId, null);
    await logInventory(ctx, Number(row.character_id), 'remove', { item: row, qty: -qty, notes: row.notes });
  });
  ctx.toast(`Removed ${row.name}.`);
  ctx.fragment(await carriedOob(ctx, Number(row.character_id)));
}

/** Move a stack to another character, or to the party stash: all of it but what's on offer to sell, which stays. */
export async function dmInvMove(ctx: Ctx, rowId: number): Promise<void> {
  const row = await packRowOr404(ctx, rowId);
  if (ctx.postStr('to', 10) === 'party') {
    if (!(await sharesPurse(ctx))) {
      ctx.htmxFail('This campaign no longer shares a party stash. Reload the page.');
    }
    const qty = await packToStash(ctx, row, null, true);
    ctx.toast(`Moved ${qty} × ${row.name} to the party stash.`);
    ctx.fragment(await carriedOob(ctx, Number(row.character_id)));
  }
  const to = (await characterById(ctx, ctx.postInt('to'))) ?? ctx.htmxFail('Pick who should receive it.');
  if (Number(to.id) === Number(row.character_id)) {
    ctx.htmxFail(`${to.name} already has it.`);
  }
  const qty = await packToPack(ctx, row, Number(to.id), null, true);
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
