// Carts: what a player picked at a store, sent to the DM to approve or decline.

import type { Ctx } from '../http/context.js';
import { now } from '../lib/text.js';
import { campaignId } from './campaigns.js';
import { PURSE_SQL } from './purse.js';

/** A line of a cart, with its item, category and what's left on the shelf (null: unlimited, or no longer sold). */
export interface CartLine {
  id: number;
  item_id: number;
  notes: string;
  quantity: number;
  unit_price_cp: number;
  /** The price the shop listed for the player, once the DM has haggled unit_price_cp; null while it costs that. */
  list_price_cp: number | null;
  name: string;
  weight: number;
  category: string;
  category_slug: string;
  stock_left: number | null;
}

/** A cart with its lines, total, character, store and the purse that pays for it. */
export interface CartDetail {
  id: number;
  character_id: number;
  store_id: number;
  status: 'open' | 'submitted' | 'approved' | 'declined';
  player_note: string;
  dm_note: string;
  created_at: string;
  submitted_at: string | null;
  decided_at: string | null;
  price_pct: number;
  character_name: string;
  coin_cp: number;
  shared_purse: number;
  store_name: string;
  lines: CartLine[];
  total_cp: number;
  unit_count: number;
  /** cartSignature() of the lines. */
  signature: string;
}

/** A cart of the current campaign with its lines, total, character and store. */
export async function cartDetail(ctx: Ctx, cartId: number): Promise<CartDetail | null> {
  const cart = await ctx.db.one<Omit<CartDetail, 'lines' | 'total_cp' | 'unit_count' | 'signature'>>(
    `SELECT c.*, ch.name AS character_name, ${PURSE_SQL} AS coin_cp, cp.shared_purse, s.name AS store_name
       FROM carts c
       JOIN characters ch ON ch.id = c.character_id
       JOIN campaigns cp ON cp.id = ch.campaign_id
       JOIN stores s ON s.id = c.store_id
      WHERE c.id = ? AND ch.campaign_id = ?`,
    [cartId, await campaignId(ctx)],
  );
  if (!cart) {
    return null;
  }
  const lines = await ctx.db.all<CartLine>(
    `SELECT ci.id, ci.item_id, ci.notes, ci.quantity, ci.unit_price_cp, ci.list_price_cp, i.name, i.weight,
            cat.name AS category, cat.slug AS category_slug,
            st.quantity AS stock_left
       FROM cart_items ci
       JOIN items i ON i.id = ci.item_id
       JOIN categories cat ON cat.id = i.category_id
       LEFT JOIN store_stock st ON st.store_id = ? AND st.item_id = ci.item_id AND st.notes = ci.notes
      WHERE ci.cart_id = ?
      ORDER BY cat.sort_order, i.name, ci.notes`,
    [cart.store_id, cartId],
  );
  let total = 0;
  let units = 0;
  for (const l of lines) {
    total += Number(l.quantity) * Number(l.unit_price_cp);
    units += Number(l.quantity);
  }
  return { ...cart, lines, total_cp: total, unit_count: units, signature: cartSignature(lines) };
}

/**
 * What a cart's lines hold, quantities and prices, as one string. The DM's Approve sends the one their page showed,
 * so a cart that changed since (a player who withdrew and changed it, another tab's haggle) isn't paid for unseen.
 */
export function cartSignature(lines: readonly Pick<CartLine, 'id' | 'quantity' | 'unit_price_cp'>[]): string {
  // Sorted as strings, so the signature matches the one the PHP app computes for the same cart.
  const parts = lines.map((l) => `${Number(l.id)}:${Number(l.quantity)}:${Number(l.unit_price_cp)}`);
  parts.sort();
  return parts.join(',');
}

/** The current campaign's carts in a status, as cartDetail() gives them: the waiting ones oldest first, settled ones newest first. */
export async function cartsWhere(ctx: Ctx, statuses: string, order: string, limit = 0): Promise<CartDetail[]> {
  const ids = await ctx.db.all<{ id: number }>(
    `SELECT c.id FROM carts c JOIN characters ch ON ch.id = c.character_id
      WHERE ch.campaign_id = ? AND c.status IN ${statuses} ORDER BY ${order}${limit ? ' LIMIT ' + Math.trunc(limit) : ''}`,
    [await campaignId(ctx)],
  );
  const carts: CartDetail[] = [];
  for (const { id } of ids) {
    const cart = await cartDetail(ctx, Number(id));
    if (cart) {
      carts.push(cart);
    }
  }
  return carts;
}

/** A cart's own row. */
export interface CartRow {
  id: number;
  character_id: number;
  store_id: number;
  status: CartDetail['status'];
  player_note: string;
  price_pct: number;
}

/** The character's active cart for a store: a submitted one if waiting on the DM, else the open one, made if asked. */
export async function activeCart(ctx: Ctx, characterId: number, storeId: number, create = false): Promise<CartRow | null> {
  const cart = await ctx.db.one<CartRow>(
    `SELECT * FROM carts WHERE character_id = ? AND store_id = ? AND status IN ('open','submitted')
      ORDER BY CASE status WHEN 'submitted' THEN 0 ELSE 1 END, id DESC LIMIT 1`,
    [characterId, storeId],
  );
  if (cart || !create) {
    return cart;
  }
  const { insertId } = await ctx.db.run("INSERT INTO carts (character_id, store_id, status, created_at) VALUES (?, ?, 'open', ?)", [characterId, storeId, now()]);
  return ctx.db.one<CartRow>('SELECT * FROM carts WHERE id = ?', [insertId]);
}
