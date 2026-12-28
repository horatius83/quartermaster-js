import { randomInt } from 'node:crypto';
import type { Param } from '../db/types.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { namedWithNotes, now } from '../lib/text.js';
import { campaignId, campaignRuleset } from './campaigns.js';
import {
  campaignValues,
  carryItem,
  HAS_TAG,
  ITEM_COLUMNS,
  ITEM_DESCRIPTION,
  ITEM_PRICE,
  ITEM_WEIGHT,
  SERVICE_SLUG,
  visibleParams,
  visibleTo,
} from './items.js';
import { lockCampaign } from './purse.js';
import type { Campaign, Item } from './types.js';

export interface StoreSummary {
  id: number;
  campaign_id: number;
  name: string;
  is_open: number;
  stock_count: number;
  [column: string]: unknown;
}

/** The current campaign's stores, A–Z, each with how many lines it stocks. */
export async function storesSummary(ctx: Ctx): Promise<StoreSummary[]> {
  return ctx.db.all<StoreSummary>(
    `SELECT s.*, (SELECT COUNT(*) FROM store_stock st WHERE st.store_id = s.id) AS stock_count
       FROM stores s WHERE s.campaign_id = ? ORDER BY s.name`,
    [await campaignId(ctx)],
  );
}

export interface Store {
  id: number;
  campaign_id: number;
  name: string;
  kind: string;
  blurb: string;
  is_open: number;
  restricted: number;
  created_at: string;
}

/** A store of the current campaign. Another campaign's reads as not found. */
export async function storeById(ctx: Ctx, id: number): Promise<Store | null> {
  return ctx.db.one<Store>('SELECT * FROM stores WHERE id = ? AND campaign_id = ?', [id, await campaignId(ctx)]);
}

/** A shelf line as the DM sees it, with viewers: the ids of the characters who see it, or null for everyone. */
export interface StockRow {
  id: number;
  store_id: number;
  notes: string;
  price_cp: number;
  quantity: number | null;
  restricted: number;
  item_id: number;
  name: string;
  weight: number;
  description?: string | null;
  category: string;
  category_slug: string;
  /** Whether it's on sale, and for how much: null is the shelf price, as for a line that isn't. */
  on_sale: boolean;
  sale_price_cp: number | null;
  viewers: number[] | null;
}

/** A shelf line as queried, before its sale and viewers are worked out. */
type StockRecord = Omit<StockRow, 'viewers' | 'on_sale'> & { sale_id: number | null };

/** The sale a shelf line st is on, if any. */
const SALE_JOIN = 'LEFT JOIN stock_on_sale os ON os.stock_id = st.id';

/** Whether the character (the one placeholder) sees the shelf line st: every line that isn't restricted, else only its viewers. */
export const STOCK_SEEN_SQL = '(st.restricted = 0 OR EXISTS (SELECT 1 FROM stock_viewers v WHERE v.stock_id = st.id AND v.character_id = ?))';

/** A store's shelf lines as the DM sees them, each with who sees it (viewers). */
export async function storeStockRows(ctx: Ctx, storeId: number): Promise<StockRow[]> {
  const rows = await ctx.db.all<StockRecord>(
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_DESCRIPTION} AS description,
            cat.name AS category, cat.slug AS category_slug, os.stock_id AS sale_id, os.sale_price_cp
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
       ${campaignValues('(SELECT campaign_id FROM stores WHERE id = st.store_id)')}
       JOIN categories cat ON cat.id = i.category_id
       ${SALE_JOIN}
      WHERE st.store_id = ?
      ORDER BY cat.sort_order, i.name, st.notes`,
    [storeId],
  );
  const viewers = new Map<number, number[]>();
  for (const v of await ctx.db.all<{ stock_id: number; character_id: number }>(
    'SELECT v.stock_id, v.character_id FROM stock_viewers v JOIN store_stock st ON st.id = v.stock_id WHERE st.store_id = ?',
    [storeId],
  )) {
    const list = viewers.get(Number(v.stock_id)) ?? [];
    list.push(Number(v.character_id));
    viewers.set(Number(v.stock_id), list);
  }
  return rows.map(({ sale_id, ...r }) => ({ ...r, on_sale: sale_id !== null, viewers: Number(r.restricted) ? (viewers.get(Number(r.id)) ?? []) : null }));
}

/** One shelf line in the current campaign, with viewers as storeStockRows() gives them. */
export async function stockRow(ctx: Ctx, id: number): Promise<StockRow | null> {
  const record = await ctx.db.one<StockRecord>(
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight,
            cat.name AS category, cat.slug AS category_slug, os.stock_id AS sale_id, os.sale_price_cp
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
       ${campaignValues('(SELECT campaign_id FROM stores WHERE id = st.store_id)')}
       JOIN categories cat ON cat.id = i.category_id
       JOIN stores s ON s.id = st.store_id
       ${SALE_JOIN}
      WHERE st.id = ? AND s.campaign_id = ?`,
    [id, await campaignId(ctx)],
  );
  if (!record) return null;
  const { sale_id, ...row } = record;
  const viewers = Number(row.restricted)
    ? (await ctx.db.all<{ character_id: number }>('SELECT character_id FROM stock_viewers WHERE stock_id = ?', [id])).map((v) => Number(v.character_id))
    : null;
  return { ...row, on_sale: sale_id !== null, viewers };
}

/** Character ids allowed in a store, or null for everyone (characters who join later too). An empty list is nobody. */
export async function storeAccessIds(ctx: Ctx, store: Pick<Store, 'id' | 'restricted'>): Promise<number[] | null> {
  if (!Number(store.restricted)) return null;
  return (await ctx.db.all<{ character_id: number }>('SELECT character_id FROM store_access WHERE store_id = ?', [store.id])).map((r) =>
    Number(r.character_id),
  );
}

/** The most a DM can charge a character, as a share of a store's prices. */
export const MAX_PRICE_PCT = 1000;

/** The most a price column (a signed INT in MySQL) holds, in copper: some 21 million gp. */
export const PRICE_CP_LIMIT = 2_147_483_647;

/** The most a shelf line's stock count (a signed INT in MySQL) holds. */
export const STOCK_QUANTITY_MAX = 2_147_483_647;

/** The share of a store's prices a character pays there, in percent (100 unless the DM set another). */
export async function pricePct(ctx: Ctx, storeId: number, characterId: number): Promise<number> {
  return Number((await ctx.db.val('SELECT price_pct FROM store_prices WHERE store_id = ? AND character_id = ?', [storeId, characterId])) ?? 100);
}

/** Each character's share of a store's prices, for those not paying 100%, by character id. */
export async function storePricePcts(ctx: Ctx, storeId: number): Promise<Map<number, number>> {
  const rows = await ctx.db.all<{ character_id: number; price_pct: number }>('SELECT character_id, price_pct FROM store_prices WHERE store_id = ?', [storeId]);
  return new Map(rows.map((r) => [Number(r.character_id), Number(r.price_pct)]));
}

/** A price at `pct` percent, to the nearest copper (half a copper rounds up). */
export function biasedPrice(cp: number, pct: number): number {
  return pct === 100 ? cp : Math.min(PRICE_CP_LIMIT, Math.floor((cp * pct + 50) / 100));
}

/**
 * What a shelf line costs before anyone's share: its sale price if it has one, else its shelf price. A sale price is
 * kept below the shelf price here, but the PHP app can lower the shelf price without knowing of the sale.
 */
export function shelfPrice(line: { price_cp: number; sale_price_cp: number | null }): number {
  const price = Number(line.price_cp);
  return line.sale_price_cp === null ? price : Math.min(price, Number(line.sale_price_cp));
}

/**
 * Bring the prices of some open cart lines up to date, as `where` picks them. A line the DM haggled keeps its price, but
 * the price it goes back to once the player changes it (list_price_cp) is brought up to date. Returns how many lines now
 * cost something else.
 */
async function repriceOpenLines(ctx: TxCtx, where: string, params: number[]): Promise<number> {
  const lines = await ctx.db.all<{ id: number; unit_price_cp: number; list_price_cp: number | null; price_cp: number; sale_price_cp: number | null; price_pct: number }>(
    `SELECT ci.id, ci.unit_price_cp, ci.list_price_cp, st.price_cp, os.sale_price_cp, COALESCE(p.price_pct, 100) AS price_pct
       FROM cart_items ci
       JOIN carts c ON c.id = ci.cart_id
       JOIN store_stock st ON st.store_id = c.store_id AND st.item_id = ci.item_id AND st.notes = ci.notes
       ${SALE_JOIN}
       LEFT JOIN store_prices p ON p.store_id = c.store_id AND p.character_id = c.character_id
      WHERE ${where} AND c.status = 'open'`,
    params,
  );
  let changed = 0;
  for (const l of lines) {
    const price = biasedPrice(shelfPrice(l), Number(l.price_pct));
    if (l.list_price_cp !== null) {
      // Haggled to what it costs now anyway: there's no deal left to keep.
      await ctx.db.run('UPDATE cart_items SET list_price_cp = ? WHERE id = ?', [price === Number(l.unit_price_cp) ? null : price, l.id]);
    } else if (price !== Number(l.unit_price_cp)) {
      await ctx.db.run('UPDATE cart_items SET unit_price_cp = ? WHERE id = ?', [price, l.id]);
      changed++;
    }
  }
  return changed;
}

/**
 * Bring the prices in a character's open cart at a store up to date with the shelf and what they pay there, so a
 * change to their share of the prices shows straight away. Carts sent to the DM keep the prices they were sent at, and
 * a line whose price the DM haggled (back in an open cart after a withdraw) keeps that deal until the player changes it.
 * Returns how many lines changed price.
 */
export function repriceOpenCart(ctx: TxCtx, storeId: number, characterId: number): Promise<number> {
  return repriceOpenLines(ctx, 'c.store_id = ? AND c.character_id = ?', [storeId, characterId]);
}

/**
 * Lock a store's row, inside a transaction. Everything that touches both a store's shelves and its carts does this first:
 * some of it needs the cart before the shelf line and some the other way round, so without one lock to queue for, two of
 * them could each hold what the other waits for, and MySQL would fail one. saveStore() has it from updating the row.
 */
export async function lockStore(ctx: TxCtx, storeId: number): Promise<void> {
  await ctx.db.val('SELECT id FROM stores WHERE id = ?' + ctx.db.forUpdate, [storeId]);
}

/**
 * Put a shelf line on sale, for salePrice or (null) at its shelf price, or take it off. Open carts holding it follow, as
 * in repriceOpenCart(). Call inside a transaction, with the line locked by lockStockPrice().
 */
export async function setStockSale(ctx: TxCtx, stockId: number, onSale: boolean, salePrice: number | null): Promise<void> {
  await ctx.db.run('DELETE FROM stock_on_sale WHERE stock_id = ?', [stockId]);
  if (onSale) {
    await ctx.db.run('INSERT INTO stock_on_sale (stock_id, sale_price_cp) VALUES (?, ?)', [stockId, salePrice]);
  }
  await repriceOpenLines(ctx, 'st.id = ?', [stockId]);
}

/**
 * Follow up a shelf line's new price: open carts holding it take it on, as in repriceOpenCart(), and a sale price that's
 * no longer below it goes, leaving the line on sale at its shelf price. Returns whether a sale price went. Call inside
 * the transaction that changed the price.
 */
export async function stockPriceChanged(ctx: TxCtx, stockId: number, price: number): Promise<boolean> {
  const { changes } = await ctx.db.run('UPDATE stock_on_sale SET sale_price_cp = NULL WHERE stock_id = ? AND sale_price_cp >= ?', [stockId, price]);
  await repriceOpenLines(ctx, 'st.id = ?', [stockId]);
  return changes > 0;
}

/**
 * Longest notes a shelf line takes. Shorter than a pack's 255, so the unique key over them fits MySQL's 767-byte index
 * limit on older hosts (191 four-byte characters).
 */
export const STOCK_NOTES_MAX = 191;

/**
 * The notes posted for a shelf line, with curly quotes made straight. Notes match exactly, so without this a spell
 * picked from the suggestions ("Hunter’s Mark") or typed on a phone would be a different line from the same spell
 * typed on a keyboard ("Hunter's Mark").
 */
export function postedStockNotes(ctx: Ctx): string {
  return ctx.postStr('notes', STOCK_NOTES_MAX).replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

/** Take a shelf line out of the store's open carts, so players can't buy it. Returns how many lines went. */
export async function removeFromOpenCarts(ctx: TxCtx, storeId: number, itemId: number, notes: string): Promise<number> {
  const { changes } = await ctx.db.run(
    "DELETE FROM cart_items WHERE item_id = ? AND notes = ? AND cart_id IN (SELECT id FROM carts WHERE store_id = ? AND status = 'open')",
    [itemId, notes, storeId],
  );
  return changes;
}

/** Take a shelf line out of the open carts of characters who no longer see it. Returns how many lines went. */
export async function removeUnseenFromOpenCarts(ctx: TxCtx, stockId: number): Promise<number> {
  // MySQL won't delete from a table its subquery reads, except through a derived table like this one.
  const { changes } = await ctx.db.run(
    `DELETE FROM cart_items WHERE id IN (SELECT id FROM (
       SELECT ci.id FROM cart_items ci
         JOIN carts c ON c.id = ci.cart_id
         JOIN store_stock st ON st.store_id = c.store_id AND st.item_id = ci.item_id AND st.notes = ci.notes
        WHERE st.id = ? AND c.status = 'open' AND st.restricted = 1
          AND NOT EXISTS (SELECT 1 FROM stock_viewers v WHERE v.stock_id = st.id AND v.character_id = c.character_id)
     ) unseen)`,
    [stockId],
  );
  return changes;
}

/** A shelf line as a character shops it: only lines they see, at the price they pay there. */
export interface Ware {
  id: number;
  store_id: number;
  notes: string;
  price_cp: number;
  quantity: number | null;
  restricted: number;
  item_id: number;
  name: string;
  weight: number;
  description: string | null;
  category: string;
  category_slug: string;
  on_sale: boolean;
  /** What they'd pay if it weren't on sale, when that's more than price_cp; else null. */
  was_cp: number | null;
}

/** The shelf lines of a store a character sees, at the prices they pay there. */
export async function storeWares(ctx: Ctx, storeId: number, characterId: number): Promise<Ware[]> {
  const pct = await pricePct(ctx, storeId, characterId);
  const rows = await ctx.db.all<Omit<Ware, 'on_sale' | 'was_cp'> & { sale_id: number | null; sale_price_cp: number | null }>(
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_DESCRIPTION} AS description,
            cat.name AS category, cat.slug AS category_slug, os.stock_id AS sale_id, os.sale_price_cp
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
       ${campaignValues('(SELECT campaign_id FROM stores WHERE id = st.store_id)')}
       JOIN categories cat ON cat.id = i.category_id
       ${SALE_JOIN}
      WHERE st.store_id = ? AND ${STOCK_SEEN_SQL}
      ORDER BY cat.sort_order, i.name, st.notes`,
    [storeId, characterId],
  );
  return rows.map(({ sale_id, sale_price_cp, ...r }) => {
    const price = biasedPrice(shelfPrice({ price_cp: r.price_cp, sale_price_cp }), pct);
    const full = biasedPrice(Number(r.price_cp), pct);
    return { ...r, price_cp: price, on_sale: sale_id !== null, was_cp: price < full ? full : null };
  });
}

/** A shelf line as stockRowFor() gives it. */
export interface StockFor {
  id: number;
  store_id: number;
  item_id: number;
  notes: string;
  price_cp: number;
  quantity: number | null;
  name: string;
}

/** How many of a shelf line are left (null: unlimited) for a character who can see it, or null when it's gone or hidden from them. */
export function shelfStockFor(ctx: Ctx, storeId: number, itemId: number, notes: string, characterId: number): Promise<{ quantity: number | null } | null> {
  return ctx.db.one<{ quantity: number | null }>(
    `SELECT st.quantity FROM store_stock st WHERE st.store_id = ? AND st.item_id = ? AND st.notes = ? AND ${STOCK_SEEN_SQL}`,
    [storeId, itemId, notes, characterId],
  );
}

/**
 * One shelf line as a character sees it, at the price they pay; null if it's gone or they don't see it. With
 * `forUpdate` (a transaction's ctx.db.forUpdate), the line stays as read until the transaction ends, so the DM can't hide it meanwhile.
 */
export async function stockRowFor(ctx: Ctx, stockId: number, characterId: number, forUpdate = ''): Promise<StockFor | null> {
  const found = await ctx.db.one<StockFor & { sale_price_cp: number | null }>(
    `SELECT st.id, st.store_id, st.item_id, st.notes, st.price_cp, st.quantity, i.name, os.sale_price_cp
       FROM store_stock st JOIN items i ON i.id = st.item_id ${SALE_JOIN}
      WHERE st.id = ? AND ${STOCK_SEEN_SQL}${forUpdate}`,
    [stockId, characterId],
  );
  if (!found) return null;
  const { sale_price_cp, ...row } = found;
  const price = shelfPrice({ price_cp: row.price_cp, sale_price_cp });
  return { ...row, price_cp: biasedPrice(price, await pricePct(ctx, Number(row.store_id), characterId)) };
}

/**
 * Take out of an open cart the lines no longer for sale to its character: pulled from the shelf, or hidden from them,
 * while the cart was with the DM. Open carts lose those as it happens. Returns how many lines went.
 */
export async function removeUnsoldFromCart(ctx: Ctx, cartId: number): Promise<number> {
  const { changes } = await ctx.db.run(
    `DELETE FROM cart_items WHERE id IN (SELECT id FROM (
       SELECT ci.id FROM cart_items ci
         JOIN carts c ON c.id = ci.cart_id
         LEFT JOIN store_stock st ON st.store_id = c.store_id AND st.item_id = ci.item_id AND st.notes = ci.notes
        WHERE c.id = ? AND c.status = 'open'
          AND (st.id IS NULL OR (st.restricted = 1
               AND NOT EXISTS (SELECT 1 FROM stock_viewers v WHERE v.stock_id = st.id AND v.character_id = c.character_id)))
     ) unsold)`,
    [cartId],
  );
  return changes;
}

/** Open stores this character may shop in, A–Z. */
export function storesForCharacter(ctx: Ctx, characterId: number): Promise<Store[]> {
  return ctx.db.all<Store>(
    `SELECT s.* FROM stores s
      WHERE s.is_open = 1
        AND s.campaign_id = (SELECT campaign_id FROM characters WHERE id = ?)
        AND (s.restricted = 0
             OR EXISTS (SELECT 1 FROM store_access a WHERE a.store_id = s.id AND a.character_id = ?))
      ORDER BY s.name`,
    [characterId, characterId],
  );
}

/** The id of the current campaign's first store, A–Z, or null when it has none. */
export async function firstStoreId(ctx: Ctx): Promise<number | null> {
  const id = await ctx.db.val('SELECT id FROM stores WHERE campaign_id = ? ORDER BY name LIMIT 1', [await campaignId(ctx)]);
  return id == null ? null : Number(id);
}

/** Open a store in the current campaign, hidden from players until the DM opens it. Returns its id. */
export async function createStore(ctx: Ctx, name: string, kind: string): Promise<number> {
  const { insertId } = await ctx.db.run('INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (?, ?, ?, ?, 0, ?)', [
    await campaignId(ctx),
    name,
    kind,
    '',
    now(),
  ]);
  return insertId;
}

/**
 * Save a store's details, who of the party (`partyIds`) can shop there (`access`) and the share of the prices each
 * pays (`pcts`, leaving out 100%). Open carts show the new prices straight away. Call inside a transaction.
 */
export async function saveStore(
  ctx: TxCtx,
  storeId: number,
  details: { name: string; kind: string; blurb: string },
  partyIds: readonly number[],
  access: readonly number[],
  pcts: ReadonlyMap<number, number>,
): Promise<void> {
  // Everyone ticked = no restriction (so new characters can shop too). Nobody ticked = nobody.
  const restricted = access.length < partyIds.length;
  await ctx.db.run('UPDATE stores SET name = ?, kind = ?, blurb = ?, restricted = ? WHERE id = ?', [
    details.name,
    details.kind,
    details.blurb,
    restricted ? 1 : 0,
    storeId,
  ]);
  await ctx.db.run('DELETE FROM store_access WHERE store_id = ?', [storeId]);
  if (restricted) {
    for (const cid of access) {
      await ctx.db.run('INSERT INTO store_access (store_id, character_id) VALUES (?, ?)', [storeId, cid]);
    }
  }
  const before = await storePricePcts(ctx, storeId);
  await ctx.db.run('DELETE FROM store_prices WHERE store_id = ?', [storeId]);
  for (const [cid, pct] of pcts) {
    await ctx.db.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, ?)', [storeId, cid, pct]);
  }
  for (const cid of partyIds) {
    if ((before.get(cid) ?? 100) !== (pcts.get(cid) ?? 100)) {
      await repriceOpenCart(ctx, storeId, cid);
    }
  }
}

export async function setStoreOpen(ctx: Ctx, storeId: number, open: boolean): Promise<void> {
  await ctx.db.run('UPDATE stores SET is_open = ? WHERE id = ?', [open ? 1 : 0, storeId]);
}

export async function deleteStore(ctx: Ctx, storeId: number): Promise<void> {
  await ctx.db.run('DELETE FROM stores WHERE id = ?', [storeId]);
}

/**
 * Copy a store from campaign `fromId` to `toId`, both `owner`'s: its shelves too when the two play the same system.
 * Returns the campaign it went to, whether they play the same system, and how many shelf lines went. Refuses
 * (UserError) a campaign or store gone meanwhile. Call inside a transaction.
 */
export async function copyStore(
  ctx: TxCtx,
  store: Pick<Store, 'id' | 'name'>,
  fromId: number,
  toId: number,
  owner: number,
): Promise<[Campaign, boolean, number]> {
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
  const live = await ctx.db.one<Store>('SELECT * FROM stores WHERE id = ? AND campaign_id = ?', [store.id, fromId]);
  if (!live) {
    throw new UserError(`${store.name} has closed.`);
  }
  const { insertId: copyId } = await ctx.db.run(
    'INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (?, ?, ?, ?, 0, ?)',
    [toId, live.name, live.kind, live.blurb, now()],
  );
  const lines = sameSystem
    ? (
        await ctx.db.run(
          `INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity)
           SELECT ?, item_id, notes, price_cp, quantity FROM store_stock WHERE store_id = ?`,
          [copyId, store.id],
        )
      ).changes
    : 0;
  if (lines) {
    await ctx.db.run(
      `INSERT INTO stock_on_sale (stock_id, sale_price_cp)
       SELECT copy.id, os.sale_price_cp
         FROM stock_on_sale os
         JOIN store_stock st ON st.id = os.stock_id
         JOIN store_stock copy ON copy.item_id = st.item_id AND copy.notes = st.notes
        WHERE st.store_id = ? AND copy.store_id = ?`,
      [store.id, copyId],
    );
    // This campaign's own items aren't in the other's catalog: the copy's shelves hold the other campaign's item of
    // that name, or a copy of this one made its own.
    const own = await ctx.db.all<Item>(
      `SELECT DISTINCT ${ITEM_COLUMNS} FROM store_stock st JOIN items i ON i.id = st.item_id ${campaignValues('?')}
        WHERE st.store_id = ? AND i.owner_campaign_id = ?`,
      [fromId, copyId, fromId],
    );
    for (const item of own) {
      const theirs = await carryItem(ctx, item, fromId, toId);
      await ctx.db.run('UPDATE store_stock SET item_id = ? WHERE store_id = ? AND item_id = ?', [Number(theirs.id), copyId, Number(item.id)]);
    }
  }
  return [target, sameSystem, lines];
}

/** A shelf line of `itemId` with these notes at a store, or null. */
export function stockLineAt(ctx: Ctx, storeId: number, itemId: number, notes: string): Promise<{ id: number } | null> {
  return ctx.db.one<{ id: number }>('SELECT id FROM store_stock WHERE store_id = ? AND item_id = ? AND notes = ?', [storeId, itemId, notes]);
}

/** The most catalog items "Fill at random" puts on a shelf at once. */
export const RANDOM_STOCK_MAX = 50;

/**
 * What "Fill at random" draws from: a category (null for any but services, which an "any" draw would otherwise scatter
 * through every shop), a tag the item must carry ('' for any), and the lowest and highest catalog price (null for no limit).
 */
export interface RandomStockFilter {
  categoryId: number | null;
  tag: string;
  minCp: number | null;
  maxCp: number | null;
}

/** A catalog item a random fill can stock. */
export interface StockCandidate {
  id: number;
  name: string;
  price_cp: number;
}

/** The current campaign's system's items matching the filter that the store doesn't stock yet, under any notes. */
export async function randomStockCandidates(ctx: Ctx, storeId: number, f: RandomStockFilter): Promise<StockCandidate[]> {
  const campaign = await campaignId(ctx);
  let sql = `SELECT i.id, i.name, ${ITEM_PRICE} AS price_cp FROM items i ${campaignValues('?')} JOIN categories cat ON cat.id = i.category_id
              WHERE ${visibleTo()} AND NOT EXISTS (SELECT 1 FROM store_stock st WHERE st.store_id = ? AND st.item_id = i.id)`;
  const params: Param[] = [campaign, ...visibleParams(await campaignRuleset(ctx), campaign), storeId];
  if (f.categoryId !== null) {
    sql += ' AND i.category_id = ?';
    params.push(f.categoryId);
  } else {
    sql += ' AND cat.slug <> ?';
    params.push(SERVICE_SLUG);
  }
  if (f.tag !== '') {
    sql += ` AND ${HAS_TAG}`;
    params.push(f.tag, f.tag);
  }
  if (f.minCp !== null) {
    sql += ` AND ${ITEM_PRICE} >= ?`;
    params.push(f.minCp);
  }
  if (f.maxCp !== null) {
    sql += ` AND ${ITEM_PRICE} <= ?`;
    params.push(f.maxCp);
  }
  return ctx.db.all<StockCandidate>(sql + ' ORDER BY i.id', params);
}

/** Up to `count` of `rows`, picked at random, each at most once. */
export function pickRandom<T>(rows: readonly T[], count: number): T[] {
  const pool = [...rows];
  const picked: T[] = [];
  while (picked.length < count && pool.length) {
    picked.push(pool.splice(randomInt(pool.length), 1)[0]!);
  }
  return picked;
}

/** Put a new line on a store's shelf; `quantity` null is unlimited. */
export async function addStockLine(ctx: Ctx, storeId: number, itemId: number, notes: string, priceCp: number, quantity: number | null): Promise<void> {
  await ctx.db.run('INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, ?, ?, ?)', [storeId, itemId, notes, priceCp, quantity]);
}

/**
 * Set a shelf line's price and count, and its notes. Returns how many open carts dropped it, and whether its sale price
 * went (see stockPriceChanged). New notes make it a different thing (another spell on the scroll): refused (UserError)
 * while a cart waiting on the DM holds it or another line has those notes, and open carts drop the old line. Call inside
 * a transaction.
 */
export async function changeStockLine(
  ctx: TxCtx,
  row: Pick<StockRow, 'id' | 'store_id' | 'item_id' | 'notes' | 'name'>,
  notes: string,
  priceCp: number,
  quantity: number | null,
): Promise<{ dropped: number; saleGone: boolean }> {
  const stockId = Number(row.id);
  await lockStore(ctx, Number(row.store_id));
  if (notes === row.notes) {
    await ctx.db.run('UPDATE store_stock SET price_cp = ?, quantity = ? WHERE id = ?', [priceCp, quantity, stockId]);
    return { dropped: 0, saleGone: await stockPriceChanged(ctx, stockId, priceCp) };
  }
  // Lock the carts holding the old line, so none is sent to the DM while this decides.
  const holders = await ctx.db.all<{ status: string }>(
    `SELECT c.status FROM carts c JOIN cart_items ci ON ci.cart_id = c.id
      WHERE c.store_id = ? AND c.status IN ('open','submitted') AND ci.item_id = ? AND ci.notes = ?` + ctx.db.forUpdate,
    [row.store_id, row.item_id, row.notes],
  );
  if (holders.some((h) => h.status === 'submitted')) {
    throw new UserError(`A cart waiting on you holds ${namedWithNotes(row.name, row.notes)}. Approve or decline it before changing the notes.`);
  }
  if (await ctx.db.val('SELECT 1 FROM store_stock WHERE store_id = ? AND item_id = ? AND notes = ? AND id <> ?', [row.store_id, row.item_id, notes, stockId])) {
    throw new UserError(`${namedWithNotes(row.name, notes)} is already on the shelf.`);
  }
  await ctx.db.run('UPDATE store_stock SET notes = ?, price_cp = ?, quantity = ? WHERE id = ?', [notes, priceCp, quantity, stockId]);
  const saleGone = await stockPriceChanged(ctx, stockId, priceCp);
  // As when it's pulled from the shelf: open carts drop the old line, and their players add the new one if they want it.
  return { dropped: await removeFromOpenCarts(ctx, Number(row.store_id), Number(row.item_id), row.notes), saleGone };
}

/**
 * Who sees a shelf line: everyone (characters who join later too), or only the characters `viewers`. Returns how many
 * open carts dropped it, as when it's pulled from the shelf. Call inside a transaction.
 */
export async function setStockViewers(ctx: TxCtx, row: Pick<StockRow, 'id' | 'store_id'>, everyone: boolean, viewers: readonly number[]): Promise<number> {
  const stockId = Number(row.id);
  await lockStore(ctx, Number(row.store_id));
  await ctx.db.run('UPDATE store_stock SET restricted = ? WHERE id = ?', [everyone ? 0 : 1, stockId]);
  await ctx.db.run('DELETE FROM stock_viewers WHERE stock_id = ?', [stockId]);
  if (!everyone) {
    for (const cid of viewers) {
      await ctx.db.run('INSERT INTO stock_viewers (stock_id, character_id) VALUES (?, ?)', [stockId, cid]);
    }
  }
  return removeUnseenFromOpenCarts(ctx, stockId);
}

/** A shelf line's price, with its store and the line locked inside a transaction, or null when it's gone. */
export async function lockStockPrice(ctx: TxCtx, row: Pick<StockRow, 'id' | 'store_id'>): Promise<number | null> {
  await lockStore(ctx, Number(row.store_id));
  const live = await ctx.db.one<{ price_cp: number }>('SELECT price_cp FROM store_stock WHERE id = ?' + ctx.db.forUpdate, [row.id]);
  return live ? Number(live.price_cp) : null;
}

/** Pull a line from the shelf, and out of any open carts, so players can't buy it. */
export async function deleteStockLine(ctx: TxCtx, row: Pick<StockRow, 'id' | 'store_id' | 'item_id' | 'notes'>): Promise<void> {
  // Adding to a cart locks the store too, so a line being added now goes with the rest, or finds the shelf without it.
  await lockStore(ctx, Number(row.store_id));
  await ctx.db.run('DELETE FROM store_stock WHERE id = ?', [row.id]);
  await removeFromOpenCarts(ctx, Number(row.store_id), Number(row.item_id), row.notes);
}
