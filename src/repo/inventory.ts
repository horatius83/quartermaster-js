// Packs and the party stash: their stacks, and moving items between them.

import type { Param } from '../db/types.js';
import type { Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { campaignId } from './campaigns.js';
import { logInventory, logParty } from './log.js';
import { lockCampaign } from './purse.js';

/** A stack in a pack or the party stash, with its item and category, as the pack and stash tables draw it. */
export interface StackRow {
  id: number;
  quantity: number;
  notes: string;
  item_id: number;
  name: string;
  weight: number;
  price_cp: number;
  description: string | null;
  category: string;
  category_slug: string;
}

/** A stack in a character's pack, with whose pack it is and their campaign. */
export interface PackRow extends StackRow {
  character_id: number;
  campaign_id: number;
}

/** A stack in a campaign's party stash. */
export interface StashRow extends StackRow {
  campaign_id: number;
}

/** The tables holding stacks: packs, and party stashes. */
export type StackTable = 'inventory' | 'party_items';

/** Sales still waiting on someone, as SQL: their items can't be moved or offered again. */
export const OPEN_SALE_STATUSES = "('pending','countered')";

/** A character's pack, in category order, or only the stacks of one category. */
export function inventoryRows(ctx: Ctx, characterId: number, categorySlug = ''): Promise<StackRow[]> {
  let sql = `SELECT inv.id, inv.quantity, inv.notes, i.id AS item_id, i.name, i.weight, i.price_cp,
                    i.description,
                    cat.name AS category, cat.slug AS category_slug
               FROM inventory inv
               JOIN items i ON i.id = inv.item_id
               JOIN categories cat ON cat.id = i.category_id
              WHERE inv.character_id = ?`;
  const params: Param[] = [characterId];
  if (categorySlug !== '') {
    sql += ' AND cat.slug = ?';
    params.push(categorySlug);
  }
  sql += ' ORDER BY cat.sort_order, i.name';
  return ctx.db.all<StackRow>(sql, params);
}

/** One stack in a pack of the current campaign. Another campaign's reads as not found. */
export async function inventoryRow(ctx: Ctx, rowId: number): Promise<PackRow | null> {
  return ctx.db.one<PackRow>(
    `SELECT inv.id, inv.character_id, ch.campaign_id, inv.quantity, inv.notes, i.id AS item_id, i.name, i.weight,
            i.price_cp, i.description, cat.name AS category, cat.slug AS category_slug
       FROM inventory inv
       JOIN items i ON i.id = inv.item_id
       JOIN categories cat ON cat.id = i.category_id
       JOIN characters ch ON ch.id = inv.character_id
      WHERE inv.id = ? AND ch.campaign_id = ?`,
    [rowId, await campaignId(ctx)],
  );
}

/** What a character's pack weighs, in pounds. */
export async function carriedWeight(ctx: Ctx, characterId: number): Promise<number> {
  return Number(
    await ctx.db.val(
      `SELECT COALESCE(SUM(i.weight * inv.quantity), 0)
         FROM inventory inv JOIN items i ON i.id = inv.item_id
        WHERE inv.character_id = ?`,
      [characterId],
    ),
  );
}

/** Add items to a character's pack, stacking onto an existing row with the same item and notes. */
export async function addToInventory(ctx: Ctx, characterId: number, itemId: number, qty: number, notes = ''): Promise<void> {
  const existing = await ctx.db.one<{ id: number }>('SELECT id FROM inventory WHERE character_id = ? AND item_id = ? AND notes = ?', [
    characterId,
    itemId,
    notes,
  ]);
  if (existing) {
    await ctx.db.run('UPDATE inventory SET quantity = quantity + ? WHERE id = ?', [qty, existing.id]);
  } else {
    await ctx.db.run('INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, ?, ?)', [characterId, itemId, qty, notes]);
  }
}

/**
 * Add items to a campaign's party stash, stacking onto a stack with the same item and notes, as addToInventory() does.
 * Call with the campaign locked (lockCampaign), so two at once can't each start a stack of the same thing.
 */
export async function addToPartyStash(ctx: Ctx, campaign: number, itemId: number, qty: number, notes = ''): Promise<void> {
  const existing = await ctx.db.one<{ id: number }>('SELECT id FROM party_items WHERE campaign_id = ? AND item_id = ? AND notes = ?', [
    campaign,
    itemId,
    notes,
  ]);
  if (existing) {
    await ctx.db.run('UPDATE party_items SET quantity = quantity + ? WHERE id = ?', [qty, existing.id]);
  } else {
    await ctx.db.run('INSERT INTO party_items (campaign_id, item_id, quantity, notes) VALUES (?, ?, ?, ?)', [campaign, itemId, qty, notes]);
  }
}

/** The current campaign's party purse (coin_cp) and how many stacks its stash holds (stacks). */
export async function partyPurse(ctx: Ctx): Promise<{ coin_cp: number; stacks: number }> {
  const row = await ctx.db.one<{ coin_cp: number; stacks: number }>(
    'SELECT c.purse_cp AS coin_cp, (SELECT COUNT(*) FROM party_items pi WHERE pi.campaign_id = c.id) AS stacks FROM campaigns c WHERE c.id = ?',
    [await campaignId(ctx)],
  );
  return { coin_cp: Number(row?.coin_cp ?? 0), stacks: Number(row?.stacks ?? 0) };
}

/** Whether the current campaign's party stash holds anything. */
export async function partyStashHeld(ctx: Ctx): Promise<boolean> {
  return (await ctx.db.val('SELECT 1 FROM party_items WHERE campaign_id = ? LIMIT 1', [await campaignId(ctx)])) != null;
}

/** Lock a stack in `table` inside a transaction, and return how many it holds. */
export async function lockedStackQty(ctx: Ctx, table: StackTable, rowId: number): Promise<number> {
  const held = await ctx.db.val(`SELECT quantity FROM ${table} WHERE id = ?` + ctx.db.forUpdate, [rowId]);
  if (held == null) {
    throw new UserError(table === 'inventory' ? 'That item is no longer in the pack.' : 'That item is no longer in the party stash.');
  }
  return Number(held);
}

/**
 * Add `delta` (negative takes) to a stack in `table`, deleting it once it's empty. Returns how many it holds now. Pass
 * `held` when the stack is already locked; otherwise it's locked here. Call inside a transaction.
 */
export async function stepStack(ctx: Ctx, table: StackTable, rowId: number, delta: number, held: number | null = null): Promise<number> {
  const left = (held ?? (await lockedStackQty(ctx, table, rowId))) + delta;
  if (left <= 0) {
    await ctx.db.run(`DELETE FROM ${table} WHERE id = ?`, [rowId]);
  } else {
    await ctx.db.run(`UPDATE ${table} SET quantity = ? WHERE id = ?`, [left, rowId]);
  }
  return Math.max(0, left);
}

/**
 * Take `qty` (null = as many as may go) from a stack in `table`, locking it first and deleting it once it's empty. `most`
 * caps how many may go. Returns how many went. Call inside a transaction.
 */
export async function takeFromStack(ctx: Ctx, table: StackTable, rowId: number, qty: number | null, most: number | null = null): Promise<number> {
  const held = await lockedStackQty(ctx, table, rowId);
  const cap = Math.min(held, most ?? held);
  if (cap < 1) {
    throw new UserError('All of those are on offer to sell.');
  }
  const take = qty ?? cap;
  if (take < 1 || take > cap) {
    throw new UserError(cap === 1 ? 'There’s only 1 that can go.' : `Pick 1 to ${cap}.`);
  }
  await stepStack(ctx, table, rowId, -take, held);
  return take;
}

/** The key offeredQuantities() files a stack under. */
export function stackKey(itemId: number, notes: string): string {
  return itemId + '\0' + notes;
}

/**
 * How many of each of a character's stacks are already on offer, by stackKey(), so they can't be offered twice. Call
 * inside a transaction, after locking the stack, to rely on the count.
 */
export async function offeredQuantities(ctx: Ctx, characterId: number): Promise<Map<string, number>> {
  const rows = await ctx.db.all<{ item_id: number; notes: string; qty: number }>(
    `SELECT item_id, notes, SUM(quantity) AS qty FROM sales
      WHERE character_id = ? AND status IN ${OPEN_SALE_STATUSES} GROUP BY item_id, notes`,
    [characterId],
  );
  return new Map(rows.map((r) => [stackKey(Number(r.item_id), r.notes), Number(r.qty)]));
}

/**
 * Put `qty` (null = all) of a pack stack (from inventoryRow()) into its campaign's party stash, logging both sides, in
 * one transaction. With `keepOffered`, items on offer to sell stay in the pack. Returns how many moved.
 */
export function packToStash(ctx: Ctx, row: PackRow, qty: number | null, keepOffered = false): Promise<number> {
  return ctx.db.transaction(async () => {
    const campaign = Number(row.campaign_id);
    await lockCampaign(ctx, campaign);
    const most = keepOffered ? await notOffered(ctx, row) : null;
    const moved = await takeFromStack(ctx, 'inventory', Number(row.id), qty, most);
    const from = await packOwner(ctx, row);
    await addToPartyStash(ctx, campaign, Number(row.item_id), moved, row.notes);
    await logInventory(ctx, Number(from.id), 'move_out', { item: row, qty: -moved, notes: row.notes, detail: 'To the party stash' });
    await logParty(ctx, campaign, 'move_in', { item: row, qty: moved, notes: row.notes, detail: 'From ' + from.name });
    return moved;
  });
}

/**
 * How many of a pack stack aren't on offer to sell. Locks the stack before counting its offers, so an offer sent at the
 * same moment can't count the same items. Call inside a transaction, before any plain (unlocked) read: MySQL takes a
 * transaction's snapshot at its first plain read, and one taken before the stack lock would miss an offer committed
 * while this waited for it.
 */
async function notOffered(ctx: Ctx, row: PackRow): Promise<number> {
  const held = await lockedStackQty(ctx, 'inventory', Number(row.id));
  return held - ((await offeredQuantities(ctx, Number(row.character_id))).get(stackKey(Number(row.item_id), row.notes)) ?? 0);
}

/** Whose pack a stack is in. */
async function packOwner(ctx: Ctx, row: PackRow): Promise<{ id: number; name: string }> {
  const owner = await ctx.db.one<{ id: number; name: string }>('SELECT id, name FROM characters WHERE id = ?', [row.character_id]);
  if (!owner) {
    throw new UserError('That character has left the party.');
  }
  return owner;
}

/**
 * Hand `qty` (null = all) of a pack stack (from inventoryRow()) to another character in the same campaign, logging both
 * sides, in one transaction. With `keepOffered`, items on offer to sell stay in the pack. Returns how many moved.
 */
export function packToPack(ctx: Ctx, row: PackRow, toId: number, qty: number | null, keepOffered = false): Promise<number> {
  const db = ctx.db;
  return db.transaction(async () => {
    // The campaign, then the one receiving, so a pack gets one stack of a thing however many hand it over at once. Only
    // locking reads until notOffered() has run (see there).
    await lockCampaign(ctx, Number(row.campaign_id));
    const to = await db.one<{ id: number; name: string }>('SELECT id, name FROM characters WHERE id = ? AND campaign_id = ?' + db.forUpdate, [
      toId,
      row.campaign_id,
    ]);
    if (!to) {
      throw new UserError('They have left the party.');
    }
    if (Number(to.id) === Number(row.character_id)) {
      throw new UserError(`${to.name} already has it.`);
    }
    const most = keepOffered ? await notOffered(ctx, row) : null;
    const moved = await takeFromStack(ctx, 'inventory', Number(row.id), qty, most);
    const from = await packOwner(ctx, row);
    await addToInventory(ctx, Number(to.id), Number(row.item_id), moved, row.notes);
    await logInventory(ctx, Number(from.id), 'move_out', { item: row, qty: -moved, notes: row.notes, detail: 'To ' + to.name });
    await logInventory(ctx, Number(to.id), 'move_in', { item: row, qty: moved, notes: row.notes, detail: 'From ' + from.name });
    return moved;
  });
}

/** The current campaign's party stash, with the columns inventoryRows() gives a pack. */
export async function partyStashRows(ctx: Ctx): Promise<StackRow[]> {
  return ctx.db.all<StackRow>(
    `SELECT pi.id, pi.quantity, pi.notes, i.id AS item_id, i.name, i.weight, i.price_cp, i.description,
            cat.name AS category, cat.slug AS category_slug
       FROM party_items pi
       JOIN items i ON i.id = pi.item_id
       JOIN categories cat ON cat.id = i.category_id
      WHERE pi.campaign_id = ?
      ORDER BY cat.sort_order, i.name, pi.notes`,
    [await campaignId(ctx)],
  );
}

/** One stack in the current campaign's party stash. */
export async function partyStashRow(ctx: Ctx, rowId: number): Promise<StashRow | null> {
  return ctx.db.one<StashRow>(
    `SELECT pi.id, pi.campaign_id, pi.quantity, pi.notes, i.id AS item_id, i.name, i.weight, i.price_cp,
            i.description, cat.name AS category, cat.slug AS category_slug
       FROM party_items pi
       JOIN items i ON i.id = pi.item_id
       JOIN categories cat ON cat.id = i.category_id
      WHERE pi.id = ? AND pi.campaign_id = ?`,
    [rowId, await campaignId(ctx)],
  );
}

/** Give `qty` (null = all) of a party stash stack (from partyStashRow()) to a character, logging both sides. Returns how many moved. */
export function stashToPack(ctx: Ctx, row: StashRow, char: { id: number; name: string }, qty: number | null): Promise<number> {
  const db = ctx.db;
  return db.transaction(async () => {
    // The campaign, then the character, so a pack gets one stack of a thing however many take it at once.
    await lockCampaign(ctx, Number(row.campaign_id));
    await db.val('SELECT id FROM characters WHERE id = ?' + db.forUpdate, [char.id]);
    const moved = await takeFromStack(ctx, 'party_items', Number(row.id), qty);
    await addToInventory(ctx, Number(char.id), Number(row.item_id), moved, row.notes);
    await logParty(ctx, Number(row.campaign_id), 'move_out', { item: row, qty: -moved, notes: row.notes, detail: 'To ' + char.name });
    await logInventory(ctx, Number(char.id), 'move_in', { item: row, qty: moved, notes: row.notes, detail: 'From the party stash' });
    return moved;
  });
}
