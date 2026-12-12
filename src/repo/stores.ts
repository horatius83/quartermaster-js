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
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, i.weight, i.description,
            cat.name AS category, cat.slug AS category_slug, os.stock_id AS sale_id, os.sale_price_cp
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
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
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, i.weight,
            cat.name AS category, cat.slug AS category_slug, os.stock_id AS sale_id, os.sale_price_cp
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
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
async function repriceOpenLines(ctx: Ctx, where: string, params: number[]): Promise<number> {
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
export function repriceOpenCart(ctx: Ctx, storeId: number, characterId: number): Promise<number> {
  return repriceOpenLines(ctx, 'c.store_id = ? AND c.character_id = ?', [storeId, characterId]);
}

/**
 * Put a shelf line on sale, for salePrice or (null) at its shelf price, or take it off. Open carts holding it follow, as
 * in repriceOpenCart(). Call inside a transaction, with the line locked.
 */
export async function setStockSale(ctx: Ctx, stockId: number, onSale: boolean, salePrice: number | null): Promise<void> {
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
export async function stockPriceChanged(ctx: Ctx, stockId: number, price: number): Promise<boolean> {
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
  on_sale: boolean;
  /** What they'd pay if it weren't on sale, when that's more than price_cp; else null. */
  was_cp: number | null;
}

/** The shelf lines of a store a character sees, at the prices they pay there. */
export async function storeWares(ctx: Ctx, storeId: number, characterId: number): Promise<Ware[]> {
  const pct = await pricePct(ctx, storeId, characterId);
  const rows = await ctx.db.all<Omit<Ware, 'on_sale' | 'was_cp'> & { sale_id: number | null; sale_price_cp: number | null }>(
    `SELECT st.id, st.store_id, st.notes, st.price_cp, st.quantity, st.restricted, i.id AS item_id, i.name, i.weight, i.description,
            cat.name AS category, cat.slug AS category_slug, os.stock_id AS sale_id, os.sale_price_cp
       FROM store_stock st
       JOIN items i ON i.id = st.item_id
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

/**
 * One shelf line as a character sees it, at the price they pay; null if it's gone or they don't see it. With lock
 * (inside a transaction), the line stays as read until the transaction ends, so the DM can't hide it meanwhile.
 */
export async function stockRowFor(ctx: Ctx, stockId: number, characterId: number, lock = false): Promise<StockFor | null> {
  const found = await ctx.db.one<StockFor & { sale_price_cp: number | null }>(
    `SELECT st.id, st.store_id, st.item_id, st.notes, st.price_cp, st.quantity, i.name, os.sale_price_cp
       FROM store_stock st JOIN items i ON i.id = st.item_id ${SALE_JOIN}
      WHERE st.id = ? AND ${STOCK_SEEN_SQL}${lock ? ctx.db.forUpdate : ''}`,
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
