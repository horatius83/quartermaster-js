import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';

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
  viewers: number[] | null;
}

/** Whether the character (the one placeholder) sees the shelf line st: every line that isn't restricted, else only its viewers. */
export const STOCK_SEEN_SQL = '(st.restricted = 0 OR EXISTS (SELECT 1 FROM stock_viewers v WHERE v.stock_id = st.id AND v.character_id = ?))';

/** A store's shelf lines as the DM sees them, each with who sees it (viewers). */
export async function storeStockRows(ctx: Ctx, storeId: number): Promise<StockRow[]> {
  const rows = await ctx.db.all<Omit<StockRow, 'viewers'>>(
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, i.weight, i.description,
            cat.name AS category, cat.slug AS category_slug
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
       JOIN categories cat ON cat.id = i.category_id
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
  return rows.map((r) => ({ ...r, viewers: Number(r.restricted) ? (viewers.get(Number(r.id)) ?? []) : null }));
}

/** One shelf line in the current campaign, with viewers as storeStockRows() gives them. */
export async function stockRow(ctx: Ctx, id: number): Promise<StockRow | null> {
  const row = await ctx.db.one<Omit<StockRow, 'viewers'>>(
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, i.weight,
            cat.name AS category, cat.slug AS category_slug
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
       JOIN categories cat ON cat.id = i.category_id
       JOIN stores s ON s.id = st.store_id
      WHERE st.id = ? AND s.campaign_id = ?`,
    [id, await campaignId(ctx)],
  );
  if (!row) return null;
  const viewers = Number(row.restricted)
    ? (await ctx.db.all<{ character_id: number }>('SELECT character_id FROM stock_viewers WHERE stock_id = ?', [id])).map((v) => Number(v.character_id))
    : null;
  return { ...row, viewers };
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
 * Bring the prices in a character's open cart at a store up to date with the shelf and what they pay there, so a
 * change to their share of the prices shows straight away. Carts sent to the DM keep the prices they were sent at, and
 * a line whose price the DM haggled (back in an open cart after a withdraw) keeps that deal until the player changes it.
 */
export async function repriceOpenCart(ctx: Ctx, storeId: number, characterId: number): Promise<void> {
  const pct = await pricePct(ctx, storeId, characterId);
  const lines = await ctx.db.all<{ id: number; price_cp: number }>(
    `SELECT ci.id, st.price_cp FROM cart_items ci
       JOIN carts c ON c.id = ci.cart_id
       JOIN store_stock st ON st.store_id = c.store_id AND st.item_id = ci.item_id AND st.notes = ci.notes
      WHERE c.store_id = ? AND c.character_id = ? AND c.status = 'open' AND ci.list_price_cp IS NULL`,
    [storeId, characterId],
  );
  for (const l of lines) {
    await ctx.db.run('UPDATE cart_items SET unit_price_cp = ? WHERE id = ?', [biasedPrice(Number(l.price_cp), pct), l.id]);
  }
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
export async function removeFromOpenCarts(ctx: Ctx, storeId: number, itemId: number, notes: string): Promise<number> {
  const { changes } = await ctx.db.run(
    "DELETE FROM cart_items WHERE item_id = ? AND notes = ? AND cart_id IN (SELECT id FROM carts WHERE store_id = ? AND status = 'open')",
    [itemId, notes, storeId],
  );
  return changes;
}

/** Take a shelf line out of the open carts of characters who no longer see it. Returns how many lines went. */
export async function removeUnseenFromOpenCarts(ctx: Ctx, stockId: number): Promise<number> {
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
}

/** The shelf lines of a store a character sees, at the prices they pay there. */
export async function storeWares(ctx: Ctx, storeId: number, characterId: number): Promise<Ware[]> {
  const pct = await pricePct(ctx, storeId, characterId);
  const rows = await ctx.db.all<Ware>(
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, i.weight, i.description,
            cat.name AS category, cat.slug AS category_slug
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
       JOIN categories cat ON cat.id = i.category_id
      WHERE st.store_id = ? AND ${STOCK_SEEN_SQL}
      ORDER BY cat.sort_order, i.name, st.notes`,
    [storeId, characterId],
  );
  return rows.map((r) => ({ ...r, price_cp: biasedPrice(Number(r.price_cp), pct) }));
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

/**
 * One shelf line as a character sees it, at the price they pay; null if it's gone or they don't see it. With lock
 * (inside a transaction), the line stays as read until the transaction ends, so the DM can't hide it meanwhile.
 */
export async function stockRowFor(ctx: Ctx, stockId: number, characterId: number, lock = false): Promise<StockFor | null> {
  const row = await ctx.db.one<StockFor>(
    `SELECT st.id, st.store_id, st.item_id, st.notes, st.price_cp, st.quantity, i.name
       FROM store_stock st JOIN items i ON i.id = st.item_id
      WHERE st.id = ? AND ${STOCK_SEEN_SQL}${lock ? ctx.db.forUpdate : ''}`,
    [stockId, characterId],
  );
  if (row) {
    row.price_cp = biasedPrice(Number(row.price_cp), await pricePct(ctx, Number(row.store_id), characterId));
  }
  return row;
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
