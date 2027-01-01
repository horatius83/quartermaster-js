// Packs and the party stash: their stacks, and moving items between them.

import { DbError, type Param } from '../db/types.js';
import { currentUser } from '../auth/session.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { campaignId } from './campaigns.js';
import {
  AMMUNITION_SLUG,
  campaignValues,
  categoryById,
  createItem,
  ITEM_DESCRIPTION,
  ITEM_PRICE,
  ITEM_WEIGHT,
  itemById,
  itemByName,
  SERVICE_SLUG,
  setCampaignValues,
  setItemTags,
  withItemTags,
} from './items.js';
import { lastPackEntry, logInventory, logParty } from './log.js';
import { lockCampaign } from './purse.js';
import type { Item } from './types.js';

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
  let sql = `SELECT inv.id, inv.quantity, inv.notes, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp,
                    ${ITEM_DESCRIPTION} AS description,
                    cat.name AS category, cat.slug AS category_slug
               FROM inventory inv
               JOIN items i ON i.id = inv.item_id
               ${campaignValues('(SELECT campaign_id FROM characters WHERE id = inv.character_id)')}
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

/** The columns My pack can be sorted by: the item's name, its category, or the stack's weight. */
export const PACK_SORTS = ['category', 'name', 'weight'] as const;
export type PackSort = (typeof PACK_SORTS)[number];
/** Which way: ascending is A to Z, the catalog's category order, and lightest first; descending the other way. */
export const SORT_DIRS = ['asc', 'desc'] as const;
export type SortDir = (typeof SORT_DIRS)[number];

/** A stack in a pack, and whether its player pinned it. */
export type PinnedStackRow = StackRow & { pinned: number };
type SortableRow = PinnedStackRow & { category_order: number };

// Names are compared in JS rather than SQL: SQLite's LOWER() and ordering only know ASCII, so "Élixir" came after "Zither".
const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const nameOrder = (a: SortableRow, b: SortableRow) => byName.compare(a.name, b.name) || byName.compare(a.notes, b.notes);
/** A stack's weight as the pack shows it, to 2 places, so stacks that both read "3 lb" tie however the floats came out. */
const shownWeight = (r: SortableRow) => Math.round(Number(r.weight) * Number(r.quantity) * 100);
/** Each column's ascending order, before the name, which breaks ties A to Z whichever way the column goes. */
const COLUMN_ORDER: Record<PackSort, (a: SortableRow, b: SortableRow) => number> = {
  name: nameOrder,
  category: (a, b) => Number(a.category_order) - Number(b.category_order),
  weight: (a, b) => shownWeight(a) - shownWeight(b),
};

/** A character's pack as My pack lists it: pinned stacks first, each part sorted the same way. */
export async function packRows(ctx: Ctx, characterId: number, sort: PackSort = 'category', dir: SortDir = 'asc'): Promise<PinnedStackRow[]> {
  const rows = await ctx.db.all<SortableRow>(
    `SELECT inv.id, inv.quantity, inv.notes, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp,
            ${ITEM_DESCRIPTION} AS description,
            cat.name AS category, cat.slug AS category_slug, cat.sort_order AS category_order,
            CASE WHEN pp.item_id IS NULL THEN 0 ELSE 1 END AS pinned
       FROM inventory inv
       JOIN items i ON i.id = inv.item_id
       ${campaignValues('(SELECT campaign_id FROM characters WHERE id = inv.character_id)')}
       JOIN categories cat ON cat.id = i.category_id
       LEFT JOIN pack_pins pp ON pp.character_id = inv.character_id AND pp.item_id = inv.item_id AND pp.notes = inv.notes
      WHERE inv.character_id = ?`,
    [characterId],
  );
  const sign = dir === 'desc' ? -1 : 1;
  const column = COLUMN_ORDER[sort];
  return rows
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || sign * column(a, b) || nameOrder(a, b))
    .map(({ category_order: _, ...r }) => r);
}

/** Unpin the item a pack stack holds, as its last one leaves the pack. Call before deleting the stack. */
export async function unpinStack(ctx: TxCtx, rowId: number): Promise<void> {
  await ctx.db.run(
    `DELETE FROM pack_pins
      WHERE EXISTS (SELECT 1 FROM inventory inv
                     WHERE inv.id = ? AND inv.character_id = pack_pins.character_id AND inv.item_id = pack_pins.item_id
                       AND inv.notes = pack_pins.notes)`,
    [rowId],
  );
}


/** Whether a character pinned an item (with these notes) in their pack. */
export async function isPinned(ctx: Ctx, characterId: number, itemId: number, notes: string): Promise<boolean> {
  return (await ctx.db.val('SELECT 1 FROM pack_pins WHERE character_id = ? AND item_id = ? AND notes = ?', [characterId, itemId, notes])) != null;
}

/** Pin an item (with these notes) in a character's pack, if it isn't already. Call inside a transaction holding lockPack(). */
async function addPin(ctx: TxCtx, characterId: number, itemId: number, notes: string): Promise<void> {
  if (await isPinned(ctx, characterId, itemId, notes)) return;
  await ctx.db.run('INSERT INTO pack_pins (character_id, item_id, notes) VALUES (?, ?, ?)', [characterId, itemId, notes]);
}

/**
 * Pin a pack stack (from inventoryRow()) to the top of its pack, or unpin it. The pin names the item and notes, not the
 * stack, so it outlasts the stack: used up and put back, it's still pinned. Under the pack's lock, so it can't pin a
 * stack whose last one is leaving at the same time, and leave a pin with nothing to show it on.
 */
export function setPinned(ctx: Ctx, row: PackRow, pinned: boolean): Promise<void> {
  const charId = Number(row.character_id);
  return ctx.transaction(async (ctx) => {
    await lockPack(ctx, Number(row.campaign_id), charId);
    if (!pinned) {
      await ctx.db.run('DELETE FROM pack_pins WHERE character_id = ? AND item_id = ? AND notes = ?', [charId, Number(row.item_id), row.notes]);
      return;
    }
    await lockedStackQty(ctx, 'inventory', Number(row.id));
    await addPin(ctx, charId, Number(row.item_id), row.notes);
  });
}

/** One stack in a pack of the current campaign. Another campaign's reads as not found. */
export async function inventoryRow(ctx: Ctx, rowId: number): Promise<PackRow | null> {
  return ctx.db.one<PackRow>(
    `SELECT inv.id, inv.character_id, ch.campaign_id, inv.quantity, inv.notes, i.id AS item_id, i.name,
            ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp, ${ITEM_DESCRIPTION} AS description,
            cat.name AS category, cat.slug AS category_slug
       FROM inventory inv
       JOIN items i ON i.id = inv.item_id
       ${campaignValues('(SELECT campaign_id FROM characters WHERE id = inv.character_id)')}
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
      `SELECT COALESCE(SUM(${ITEM_WEIGHT} * inv.quantity), 0)
         FROM inventory inv JOIN items i ON i.id = inv.item_id
         ${campaignValues('(SELECT campaign_id FROM characters WHERE id = inv.character_id)')}
        WHERE inv.character_id = ?`,
      [characterId],
    ),
  );
}

/**
 * What went in when items were added to a pack or the party stash: a bundle of ammunition goes in as its single pieces
 * (see landing()). `bundle` says what it came as, such as "2 × Arrows (20)", or is null when it went in as it is.
 */
export interface Landed {
  item_id: number;
  name: string;
  qty: number;
  bundle: string | null;
}

/** "From the loot box", and what it came as when that was a bundle: "From the loot box, as 1 × Arrows (20)". */
export function asLanded(detail: string, landed: Landed): string {
  return landed.bundle ? `${detail}, as ${landed.bundle}` : detail;
}

/** What it came as, for an entry with nothing else to say: "As 1 × Arrows (20)", or nothing. */
export function landedAs(landed: Landed): string | undefined {
  return landed.bundle ? 'As ' + landed.bundle : undefined;
}

/**
 * What `qty` × an item are once they're in a pack or the stash. A bundle of ammunition, such as "Arrows (20)", is its
 * single pieces, so the party holds 20 × "Arrows" to use one at a time, never a bundle to open. Call inside a
 * transaction: the single item goes in the catalog the first time.
 */
async function landing(ctx: TxCtx, itemId: number, qty: number): Promise<Landed> {
  const item = await ctx.db.one<Item & { category_slug: string }>(
    'SELECT i.*, c.slug AS category_slug FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?',
    [itemId],
  );
  const bundle = item ? bundleOf(item) : null;
  const single = bundle ? await singleItem(ctx, item!, bundle.single, bundle.size) : null;
  if (!item || !bundle || !single) {
    return { item_id: itemId, name: item?.name ?? '', qty, bundle: null };
  }
  return { item_id: Number(single.id), name: single.name, qty: qty * bundle.size, bundle: `${qty} × ${item.name}` };
}

/**
 * Add items to a character's pack, stacking onto a stack with the same item and notes. A bundle of ammunition goes in
 * as its single pieces (landing()), so log what this returns. Call inside a transaction.
 */
export async function addToInventory(ctx: TxCtx, characterId: number, itemId: number, qty: number, notes = ''): Promise<Landed> {
  const landed = await landing(ctx, itemId, qty);
  const existing = await ctx.db.one<{ id: number }>('SELECT id FROM inventory WHERE character_id = ? AND item_id = ? AND notes = ?', [
    characterId,
    landed.item_id,
    notes,
  ]);
  if (existing) {
    await ctx.db.run('UPDATE inventory SET quantity = quantity + ? WHERE id = ?', [landed.qty, existing.id]);
  } else {
    await ctx.db.run('INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, ?, ?)', [characterId, landed.item_id, landed.qty, notes]);
  }
  return landed;
}

/**
 * Add items to a campaign's party stash, as addToInventory() adds them to a pack. Call with the campaign locked
 * (lockCampaign), so two at once can't each start a stack of the same thing.
 */
export async function addToPartyStash(ctx: TxCtx, campaign: number, itemId: number, qty: number, notes = ''): Promise<Landed> {
  const landed = await landing(ctx, itemId, qty);
  const existing = await ctx.db.one<{ id: number }>('SELECT id FROM party_items WHERE campaign_id = ? AND item_id = ? AND notes = ?', [
    campaign,
    landed.item_id,
    notes,
  ]);
  if (existing) {
    await ctx.db.run('UPDATE party_items SET quantity = quantity + ? WHERE id = ?', [landed.qty, existing.id]);
  } else {
    await ctx.db.run('INSERT INTO party_items (campaign_id, item_id, quantity, notes) VALUES (?, ?, ?, ?)', [campaign, landed.item_id, landed.qty, notes]);
  }
  return landed;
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
export async function lockedStackQty(ctx: TxCtx, table: StackTable, rowId: number): Promise<number> {
  const held = await ctx.db.val(`SELECT quantity FROM ${table} WHERE id = ?` + ctx.db.forUpdate, [rowId]);
  if (held == null) {
    throw new UserError(table === 'inventory' ? 'That item is no longer in the pack.' : 'That item is no longer in the party stash.');
  }
  return Number(held);
}

/**
 * Add `delta` (negative takes) to a stack in `table`, deleting it once it's empty. Returns how many it holds now. Pass
 * `held` when the stack is already locked; otherwise it's locked here. Call inside a transaction. A pack stack's pin goes
 * with its last one, unless `keepPin`: a player who uses up their last one with − may put some back, still pinned.
 */
export async function stepStack(ctx: TxCtx, table: StackTable, rowId: number, delta: number, held: number | null = null, keepPin = false): Promise<number> {
  const left = (held ?? (await lockedStackQty(ctx, table, rowId))) + delta;
  if (left <= 0) {
    if (table === 'inventory' && !keepPin) await unpinStack(ctx, rowId);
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
export async function takeFromStack(ctx: TxCtx, table: StackTable, rowId: number, qty: number | null, most: number | null = null): Promise<number> {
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
  return ctx.transaction(async (ctx) => {
    const campaign = Number(row.campaign_id);
    await lockCampaign(ctx, campaign);
    const most = keepOffered ? await notOffered(ctx, row) : null;
    const moved = await takeFromStack(ctx, 'inventory', Number(row.id), qty, most);
    const from = await packOwner(ctx, row);
    const landed = await addToPartyStash(ctx, campaign, Number(row.item_id), moved, row.notes);
    await logInventory(ctx, Number(from.id), 'move_out', { item: row, qty: -moved, notes: row.notes, detail: 'To the party stash' });
    await logParty(ctx, campaign, 'move_in', { item: landed, qty: landed.qty, notes: row.notes, detail: asLanded('From ' + from.name, landed) });
    return moved;
  });
}

/**
 * How many of a pack stack aren't on offer to sell. Locks the stack before counting its offers, so an offer sent at the
 * same moment can't count the same items. Call inside a transaction, before any plain (unlocked) read: MySQL takes a
 * transaction's snapshot at its first plain read, and one taken before the stack lock would miss an offer committed
 * while this waited for it.
 */
async function notOffered(ctx: TxCtx, row: PackRow): Promise<number> {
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
  return ctx.transaction(async (ctx) => {
    // The campaign, then the one receiving, so a pack gets one stack of a thing however many hand it over at once. Only
    // locking reads until notOffered() has run (see there).
    await lockCampaign(ctx, Number(row.campaign_id));
    const to = await db.one<{ id: number; name: string }>('SELECT id, name FROM characters WHERE id = ? AND campaign_id = ?' + ctx.db.forUpdate, [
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
    const landed = await addToInventory(ctx, Number(to.id), Number(row.item_id), moved, row.notes);
    await logInventory(ctx, Number(from.id), 'move_out', { item: row, qty: -moved, notes: row.notes, detail: 'To ' + to.name });
    await logInventory(ctx, Number(to.id), 'move_in', { item: landed, qty: landed.qty, notes: row.notes, detail: asLanded('From ' + from.name, landed) });
    return moved;
  });
}

/**
 * Lock a pack to change its stacks: its campaign, then its character, the order everything that moves items locks them
 * in. Call inside a transaction, before locking a stack.
 *
 * Even a change to one stack needs it. Its history entry's campaign_id and character_id are foreign keys, and MySQL
 * checks one by taking a shared lock on the row it points to, which waits while another transaction holds that row. A
 * cart being approved holds both while it fills the pack, so a change that held only the stack, then wrote its entry,
 * could wait on the approval while the approval waited on the stack: a deadlock, which MySQL ends by failing one.
 */
export async function lockPack(ctx: TxCtx, campaign: number, characterId: number): Promise<void> {
  await lockCampaign(ctx, campaign);
  await ctx.db.val('SELECT id FROM characters WHERE id = ?' + ctx.db.forUpdate, [characterId]);
}

/**
 * Add `delta` to a pack stack (from inventoryRow()), negative to take some away, as − and + do, logging the change.
 * Taking more than it holds empties it; with `keepOffered`, as for its player, that's refused, and so is taking what's
 * on offer to sell. Returns how many it holds now; at 0 the stack is gone.
 */
export function stepPack(ctx: Ctx, row: PackRow, delta: number, keepOffered = false): Promise<number> {
  return ctx.transaction(async (ctx) => {
    const id = Number(row.id);
    await lockPack(ctx, Number(row.campaign_id), Number(row.character_id));
    const held = await lockedStackQty(ctx, 'inventory', id);
    if (delta < 0 && keepOffered) {
      const free = await notOffered(ctx, row);
      if (-delta > free) {
        throw new UserError(free > 0 ? `You can use up to ${free} × ${row.name}.` : `All your ${row.name} are on offer to sell.`);
      }
    }
    const left = await stepStack(ctx, 'inventory', id, delta, held, keepOffered);
    await logInventory(ctx, Number(row.character_id), 'adjust', { item: row, qty: left - held, notes: row.notes });
    return left;
  });
}

/**
 * Put `qty` of an item back in a pack whose last one its player used with −, as when they pick their arrows up after a
 * fight. That has to be the latest thing the history says happened to it, and by the signed-in player, so it can't bring
 * back what the DM took away or what was since sold or handed over. If the pack has some again, it's the same as +.
 */
export function putBackInPack(ctx: Ctx, char: { id: number; campaign_id: number }, itemId: number, notes: string, qty: number): Promise<void> {
  const db = ctx.db;
  const charId = Number(char.id);
  return ctx.transaction(async (ctx) => {
    await lockPack(ctx, Number(char.campaign_id), charId);
    const held = (await db.val('SELECT id FROM inventory WHERE character_id = ? AND item_id = ? AND notes = ?', [charId, itemId, notes])) != null;
    if (!held) {
      const last = await lastPackEntry(ctx, charId, itemId, notes);
      const mine = last?.actor_user_id != null && Number(last.actor_user_id) === Number((await currentUser(ctx))?.id);
      if (!last || !mine || last.action !== 'adjust' || Number(last.quantity) >= 0) {
        throw new UserError('You have none of those to put back.');
      }
    }
    const item = await db.one<{ item_id: number; name: string }>('SELECT id AS item_id, name FROM items WHERE id = ?', [itemId]);
    if (!item) {
      throw new UserError('You have none of those to put back.');
    }
    await addToInventory(ctx, charId, itemId, qty, notes);
    await logInventory(ctx, charId, 'adjust', { item, qty, notes });
  });
}

/**
 * What a bundle of ammunition holds, going by its name: the SRD sells it as "Arrows (20)", one item in the catalog,
 * which is 20 × "Arrows". null for anything else, as a number after another kind of item may be its charges or its level
 * ("Wand of fireballs (7)"). Shuriken count as ammunition, though the 3.5e SRD lists them with the weapons.
 */
export function bundleOf(item: { name: string; category_slug: string }): { single: string; size: number } | null {
  if (item.category_slug !== AMMUNITION_SLUG && !/^shuriken\b/i.test(item.name)) {
    return null;
  }
  const m = /^(.*\S)\s*\((\d{1,4})\)$/.exec(item.name);
  const size = Number(m?.[2]);
  return m && size > 1 ? { single: m[1]!, size } : null;
}

/**
 * The catalog item for one piece of a bundle, added to the bundle's system the first time one goes in a pack or the
 * stash, with an even share of the bundle's price and weight. They're rounded to what the catalog holds, a whole cp and
 * 0.01 lb, but never to nothing. An item the catalog already has under that name is used as it is, unless it's a
 * service: then null, and the bundle stays a bundle. Call inside a transaction.
 */
async function singleItem(ctx: TxCtx, bundle: Item, single: string, size: number): Promise<Item | null> {
  const db = ctx.db;
  const usable = async (item: Item) => ((await categoryById(ctx, Number(item.category_id)))?.slug === SERVICE_SLUG ? null : item);
  const share = (whole: number) => (whole > 0 ? Math.max(1, Math.round(whole / size)) : 0);
  const known = await itemByName(ctx, single, bundle.ruleset);
  if (known) {
    return usable(await withCampaignShare(ctx, bundle, known, share));
  }
  const weight = share(Number(bundle.weight) * 100) / 100;
  let item: Item;
  try {
    // Into the catalog the bundle is in: the template, or the campaign's own.
    const owner = Number(bundle.owner_campaign_id);
    item = await createItem(ctx, bundle.ruleset, single, Number(bundle.category_id), weight, share(Number(bundle.price_cp)), bundle.description ?? '', owner);
  } catch (e) {
    if (!(e instanceof DbError && e.isDuplicate)) throw e;
    // Another campaign in the system added it just now. A locking read sees it, where MySQL's snapshot wouldn't.
    const added = await db.one<Item>('SELECT * FROM items WHERE LOWER(name) = LOWER(?) AND ruleset = ? AND owner_campaign_id = ?' + ctx.db.forUpdate, [
      single,
      bundle.ruleset,
      Number(bundle.owner_campaign_id),
    ]);
    if (!added) throw e;
    return usable(added);
  }
  const [tagged] = await withItemTags(ctx, [bundle]);
  await setItemTags(ctx, Number(item.id), tagged!.tags);
  return withCampaignShare(ctx, bundle, item, share);
}

/**
 * A template bundle's single piece (from singleItem()) as the current campaign sees it. A campaign that changed the
 * bundle's price or weight gets its share of those for the piece too, the first time, unless it has its own for the
 * piece already. Call inside a transaction.
 */
async function withCampaignShare(ctx: TxCtx, bundle: Item, piece: Item, share: (whole: number) => number): Promise<Item> {
  if (Number(bundle.owner_campaign_id) !== 0 || Number(piece.owner_campaign_id) !== 0) return piece;
  const campaign = await campaignId(ctx);
  const seen = await itemById(ctx, Number(bundle.id), campaign);
  if (!seen || (Number(seen.weight) === Number(bundle.weight) && Number(seen.price_cp) === Number(bundle.price_cp))) return piece;
  if (await ctx.db.val('SELECT 1 FROM campaign_items WHERE campaign_id = ? AND item_id = ?', [campaign, Number(piece.id)])) return piece;
  await setCampaignValues(ctx, campaign, piece, { weight: share(Number(seen.weight) * 100) / 100, priceCp: share(Number(seen.price_cp)) });
  return (await itemById(ctx, Number(piece.id), campaign))!;
}

/**
 * Open the bundles in a pack stack (from inventoryRow()) that came before bundles went in as their single pieces: they
 * become that many single items in the same pack, with the same notes. Bundles on offer to sell stay shut. Returns what
 * came out.
 */
export function unpackBundle(ctx: Ctx, row: PackRow): Promise<Landed> {
  if (!bundleOf(row)) {
    throw new UserError(`${row.name} doesn’t come in a bundle.`);
  }
  const charId = Number(row.character_id);
  return ctx.transaction(async (ctx) => {
    // Only locking reads until notOffered() has run (see there).
    await lockPack(ctx, Number(row.campaign_id), charId);
    const pinned = await isPinned(ctx, charId, Number(row.item_id), row.notes);
    const bundles = await takeFromStack(ctx, 'inventory', Number(row.id), null, await notOffered(ctx, row));
    const landed = await addToInventory(ctx, charId, Number(row.item_id), bundles, row.notes);
    if (!landed.bundle) {
      throw new UserError(`${bundleOf(row)!.single} is a service in the catalog, so the ${row.name} can’t be unpacked.`);
    }
    // A pinned bundle's pieces stay pinned.
    if (pinned) await addPin(ctx, charId, landed.item_id, row.notes);
    await logInventory(ctx, charId, 'unpack', { item: row, qty: -bundles, notes: row.notes, detail: `Into ${landed.qty} × ${landed.name}` });
    await logInventory(ctx, charId, 'unpack', { item: landed, qty: landed.qty, notes: row.notes, detail: 'From ' + landed.bundle });
    return landed;
  });
}

/**
 * These characters' packs, in one query, by character id. Each pack is in inventoryRows()'s order. The caller decides
 * whose packs may be seen (see charactersSeenBy()).
 */
export async function packRowsOf(ctx: Ctx, characterIds: readonly number[]): Promise<Map<number, StackRow[]>> {
  if (characterIds.length === 0) return new Map();
  const rows = await ctx.db.all<StackRow & { character_id: number }>(
    `SELECT inv.character_id, inv.id, inv.quantity, inv.notes, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight,
            ${ITEM_PRICE} AS price_cp, ${ITEM_DESCRIPTION} AS description, cat.name AS category, cat.slug AS category_slug
       FROM inventory inv
       JOIN characters ch ON ch.id = inv.character_id
       JOIN items i ON i.id = inv.item_id
       ${campaignValues('ch.campaign_id')}
       JOIN categories cat ON cat.id = i.category_id
      WHERE ch.id IN (${characterIds.map(() => '?').join(', ')})
      ORDER BY cat.sort_order, i.name`,
    [...characterIds],
  );
  const packs = new Map<number, StackRow[]>();
  for (const { character_id, ...row } of rows) {
    const id = Number(character_id);
    packs.set(id, [...(packs.get(id) ?? []), row]);
  }
  return packs;
}

/** The current campaign's party stash, with the columns inventoryRows() gives a pack. */
export async function partyStashRows(ctx: Ctx): Promise<StackRow[]> {
  return ctx.db.all<StackRow>(
    `SELECT pi.id, pi.quantity, pi.notes, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp,
            ${ITEM_DESCRIPTION} AS description, cat.name AS category, cat.slug AS category_slug
       FROM party_items pi
       JOIN items i ON i.id = pi.item_id
       ${campaignValues('pi.campaign_id')}
       JOIN categories cat ON cat.id = i.category_id
      WHERE pi.campaign_id = ?
      ORDER BY cat.sort_order, i.name, pi.notes`,
    [await campaignId(ctx)],
  );
}

/** One stack in the current campaign's party stash. */
export async function partyStashRow(ctx: Ctx, rowId: number): Promise<StashRow | null> {
  return ctx.db.one<StashRow>(
    `SELECT pi.id, pi.campaign_id, pi.quantity, pi.notes, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight,
            ${ITEM_PRICE} AS price_cp, ${ITEM_DESCRIPTION} AS description, cat.name AS category, cat.slug AS category_slug
       FROM party_items pi
       JOIN items i ON i.id = pi.item_id
       ${campaignValues('pi.campaign_id')}
       JOIN categories cat ON cat.id = i.category_id
      WHERE pi.id = ? AND pi.campaign_id = ?`,
    [rowId, await campaignId(ctx)],
  );
}

/** Give `qty` (null = all) of a party stash stack (from partyStashRow()) to a character, logging both sides. Returns how many moved. */
export function stashToPack(ctx: Ctx, row: StashRow, char: { id: number; name: string }, qty: number | null): Promise<number> {
  const db = ctx.db;
  return ctx.transaction(async (ctx) => {
    // The campaign, then the character, so a pack gets one stack of a thing however many take it at once.
    await lockCampaign(ctx, Number(row.campaign_id));
    await db.val('SELECT id FROM characters WHERE id = ?' + ctx.db.forUpdate, [char.id]);
    const moved = await takeFromStack(ctx, 'party_items', Number(row.id), qty);
    const landed = await addToInventory(ctx, Number(char.id), Number(row.item_id), moved, row.notes);
    await logParty(ctx, Number(row.campaign_id), 'move_out', { item: row, qty: -moved, notes: row.notes, detail: 'To ' + char.name });
    await logInventory(ctx, Number(char.id), 'move_in', { item: landed, qty: landed.qty, notes: row.notes, detail: asLanded('From the party stash', landed) });
    return moved;
  });
}
