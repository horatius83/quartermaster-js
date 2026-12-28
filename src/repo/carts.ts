// Carts: what a player picked at a store, sent to the DM to approve or decline.

import type { Ctx, TxCtx } from '../http/context.js';
import { namedWithNotes, now } from '../lib/text.js';
import { campaignId } from './campaigns.js';
import { changePurse, lockPurse, PURSE_SQL } from './purse.js';
import { UserError } from '../lib/errors.js';
import { lockStore, stockRowFor } from './stores.js';
import { coins } from '../lib/money.js';
import { addToInventory, asLanded } from './inventory.js';
import { campaignValues, ITEM_WEIGHT, SERVICE_SLUG } from './items.js';
import { logInventory } from './log.js';
import { collectPledges } from './pools.js';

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

/** What a character promised toward another's cart, and the coin they hold. */
export interface Pledge {
  character_id: number;
  name: string;
  amount_cp: number;
  coin_cp: number;
}

/** A pledge with what it comes to: all of it, or less when the cart costs less than everyone promised. */
export type PledgeShare = Pledge & { pays_cp: number };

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
  /** Whether its player asked the party to chip in, and what the others promised (see pools.ts). */
  pooled: boolean;
  pledges: PledgeShare[];
  /** What's left for the character's own purse to pay. */
  owed_cp: number;
  /** cartSignature() of the lines and pledges. */
  signature: string;
}

/** A cart of the current campaign with its lines, total, character and store. */
export async function cartDetail(ctx: Ctx, cartId: number): Promise<CartDetail | null> {
  const cart = await ctx.db.one<Omit<CartDetail, 'lines' | 'total_cp' | 'unit_count' | 'pooled' | 'pledges' | 'owed_cp' | 'signature'>>(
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
    `SELECT ci.id, ci.item_id, ci.notes, ci.quantity, ci.unit_price_cp, ci.list_price_cp, i.name, ${ITEM_WEIGHT} AS weight,
            cat.name AS category, cat.slug AS category_slug,
            st.quantity AS stock_left
       FROM cart_items ci
       JOIN items i ON i.id = ci.item_id
       ${campaignValues('(SELECT s.campaign_id FROM carts c2 JOIN stores s ON s.id = c2.store_id WHERE c2.id = ci.cart_id)')}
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
  // A party purse pays for everything, so nobody chips in while there is one. Carts settled before it keep their record.
  const settled = cart.status === 'approved' || cart.status === 'declined';
  const pooled = (settled || !Number(cart.shared_purse)) && (await ctx.db.val('SELECT 1 FROM cart_pools WHERE cart_id = ?', [cartId])) !== null;
  const pledges = pooled ? pledgeShares(total, await cartPledges(ctx, cartId)) : [];
  return {
    ...cart,
    lines,
    total_cp: total,
    unit_count: units,
    pooled,
    pledges,
    owed_cp: total - pledges.reduce((sum, p) => sum + p.pays_cp, 0),
    signature: cartSignature(lines, pledges),
  };
}

/** What was promised toward a cart, in the order it was. With `forUpdate` (a transaction's ctx.db.forUpdate), as it stands right now. */
export async function cartPledges(ctx: Ctx, cartId: number, forUpdate = ''): Promise<Pledge[]> {
  const rows = await ctx.db.all<Pledge>(
    `SELECT p.character_id, ch.name, p.amount_cp, ch.coin_cp
       FROM cart_pledges p JOIN characters ch ON ch.id = p.character_id
      WHERE p.cart_id = ? ORDER BY p.created_at, p.character_id${forUpdate}`,
    [cartId],
  );
  return rows.map((p) => ({ ...p, character_id: Number(p.character_id), amount_cp: Number(p.amount_cp), coin_cp: Number(p.coin_cp) }));
}

/**
 * What each pledge comes to on a cart costing `total`. Usually all of it, the cart's player paying the rest. A cart that
 * got cheaper than what was promised (something taken out, or haggled down) is split in proportion to the promises, the
 * odd coppers going one each to the first.
 */
export function pledgeShares(total: number, pledges: readonly Pledge[]): PledgeShare[] {
  const promised = pledges.reduce((sum, p) => sum + p.amount_cp, 0);
  if (promised <= total) {
    return pledges.map((p) => ({ ...p, pays_cp: p.amount_cp }));
  }
  // In BigInt, since two big prices multiplied are more than a number holds exactly.
  const shares = pledges.map((p) => ({ ...p, pays_cp: Number((BigInt(p.amount_cp) * BigInt(total)) / BigInt(promised)) }));
  let odd = total - shares.reduce((sum, p) => sum + p.pays_cp, 0);
  for (const p of shares) {
    if (odd > 0 && p.pays_cp < p.amount_cp) {
      p.pays_cp++;
      odd--;
    }
  }
  return shares;
}

/**
 * What a cart's lines hold, quantities and prices, and what was promised toward it, as one string. The DM's Approve sends the one their page showed,
 * so a cart that changed since (a player who withdrew and changed it, another tab's haggle, someone chipping in) isn't
 * paid for unseen.
 */
export function cartSignature(
  lines: readonly Pick<CartLine, 'id' | 'quantity' | 'unit_price_cp'>[],
  pledges: readonly Pick<Pledge, 'character_id' | 'amount_cp'>[] = [],
): string {
  // Sorted as strings, so the signature matches the one the PHP app computes for the same cart (it has no pledges).
  const parts = lines.map((l) => `${Number(l.id)}:${Number(l.quantity)}:${Number(l.unit_price_cp)}`);
  parts.sort();
  return parts.join(',') + pledges.map((p) => `|${p.character_id}:${p.amount_cp}`).join('');
}

/** The current campaign's carts in a status, as cartDetail() gives them: the waiting ones oldest first, settled ones newest first. */
async function cartsWhere(ctx: Ctx, statuses: string, order: string, limit = 0): Promise<CartDetail[]> {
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

/** The current campaign's carts waiting on the DM, oldest first. */
export function submittedCarts(ctx: Ctx): Promise<CartDetail[]> {
  return cartsWhere(ctx, "('submitted')", 'c.submitted_at, c.id');
}

/** The current campaign's last `limit` carts the DM approved or declined, newest first. */
export function decidedCarts(ctx: Ctx, limit: number): Promise<CartDetail[]> {
  return cartsWhere(ctx, "('approved','declined')", 'c.decided_at DESC, c.id DESC', limit);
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

/** A character's last eight carts sent to the DM, newest decision first, for their pack page. */
export async function recentOrders(ctx: Ctx, characterId: number): Promise<CartDetail[]> {
  const ids = await ctx.db.all<{ id: number }>(
    `SELECT c.id FROM carts c WHERE c.character_id = ? AND c.status IN ('submitted','approved','declined')
      ORDER BY COALESCE(c.decided_at, c.submitted_at) DESC LIMIT 8`,
    [characterId],
  );
  const orders: CartDetail[] = [];
  for (const { id } of ids) {
    const order = await cartDetail(ctx, Number(id));
    if (order) orders.push(order);
  }
  return orders;
}

/**
 * Put one more of a shelf line in the character's open cart at the store, at the price they pay there, making the cart
 * if need be. Refuses (UserError) a line gone, hidden from them, from another store or out of stock, and a cart that's
 * with the DM. Returns the line's name, with its notes. Call inside a transaction: the shelf line stays locked from the
 * check to the add, so the DM can't hide it from this character between them.
 */
export async function addOneToCart(ctx: TxCtx, characterId: number, storeId: number, stockId: number): Promise<string> {
  await lockStore(ctx, storeId);
  // At the price this character pays here; a line hidden from them is as good as gone.
  const stock = await stockRowFor(ctx, stockId, characterId, ctx.db.forUpdate);
  if (!stock) {
    throw new UserError('That item is no longer for sale.');
  }
  if (Number(stock.store_id) !== storeId) {
    throw new UserError('That item is not sold here.');
  }
  const cart = (await activeCart(ctx, characterId, storeId, true))!;
  if (cart.status === 'submitted') {
    throw new UserError('Your cart is with the DM. Withdraw it to make changes.');
  }
  const named = namedWithNotes(stock.name, stock.notes);
  const line = await ctx.db.one<{ id: number; quantity: number }>('SELECT * FROM cart_items WHERE cart_id = ? AND item_id = ? AND notes = ?', [
    cart.id,
    stock.item_id,
    stock.notes,
  ]);
  const newQty = (line ? Number(line.quantity) : 0) + 1;
  if (stock.quantity !== null && newQty > Number(stock.quantity)) {
    throw new UserError(`Only ${Number(stock.quantity)} × ${named} in stock.`);
  }
  if (line) {
    // At today's price, which also ends any price the DM haggled for the lot they saw.
    await ctx.db.run('UPDATE cart_items SET quantity = ?, unit_price_cp = ?, list_price_cp = NULL WHERE id = ?', [newQty, stock.price_cp, line.id]);
  } else {
    await ctx.db.run('INSERT INTO cart_items (cart_id, item_id, notes, quantity, unit_price_cp) VALUES (?, ?, ?, 1, ?)', [
      cart.id,
      stock.item_id,
      stock.notes,
      stock.price_cp,
    ]);
  }
  return named;
}

/** A cart line, with its cart's character, store and status. */
export interface CartLineOwner {
  id: number;
  item_id: number;
  notes: string;
  quantity: number;
  character_id: number;
  store_id: number;
  status: string;
}

export function cartLineWithCart(ctx: Ctx, lineId: number): Promise<CartLineOwner | null> {
  return ctx.db.one<CartLineOwner>('SELECT ci.*, c.character_id, c.store_id, c.status FROM cart_items ci JOIN carts c ON c.id = ci.cart_id WHERE ci.id = ?', [
    lineId,
  ]);
}

export async function deleteCartLine(ctx: Ctx, lineId: number): Promise<void> {
  await ctx.db.run('DELETE FROM cart_items WHERE id = ?', [lineId]);
}

/**
 * Change how many of a line a cart holds. A price the DM haggled was for the lot they saw, so a new quantity goes back
 * to the price the line was added at.
 */
export async function setCartLineQty(ctx: Ctx, lineId: number, quantity: number): Promise<void> {
  await ctx.db.run('UPDATE cart_items SET quantity = ?, unit_price_cp = COALESCE(list_price_cp, unit_price_cp), list_price_cp = NULL WHERE id = ?', [
    quantity,
    lineId,
  ]);
}

/**
 * Send an open cart to the DM, with the player's note and the share of the prices the character pays at the store,
 * which its lines are at, for the DM to see.
 */
export async function submitCart(ctx: Ctx, cartId: number, storeId: number, characterId: number, playerNote: string): Promise<void> {
  await ctx.db.run(
    `UPDATE carts SET status = 'submitted', player_note = ?, submitted_at = ?,
            price_pct = COALESCE((SELECT p.price_pct FROM store_prices p WHERE p.store_id = ? AND p.character_id = ?), 100)
      WHERE id = ?`,
    [playerNote, now(), storeId, characterId, cartId],
  );
}

/** Take a cart back from the DM, open again. False when the DM got to it first. */
export async function reopenCart(ctx: Ctx, cartId: number): Promise<boolean> {
  const { changes } = await ctx.db.run("UPDATE carts SET status = 'open', submitted_at = NULL WHERE id = ? AND status = 'submitted'", [cartId]);
  return changes > 0;
}

/** Approving a cart whose lines changed since the DM's page showed them. */
export class CartChanged extends UserError {}

/**
 * Approve a cart the player sent: take the stock off the shelves, put the things in the pack (a service only in the
 * history) and take the coin from the purse, or the party purse while it's shared. `seen` is the cartSignature() of the
 * lines the DM's page showed: if they've changed since, it's a CartChanged. Refuses (UserError) a cart handled already,
 * an empty one, one the purse can't pay for, and lines no longer sold or out of stock. Call inside a transaction.
 */
export async function approveCart(ctx: TxCtx, { id: cartId, store_id: storeId }: Pick<CartDetail, 'id' | 'store_id'>, seen: string): Promise<void> {
  await lockStore(ctx, Number(storeId));
  // Lock the cart and the purse so two clicks can't spend the same coin twice.
  const cart = await ctx.db.one<{ id: number; status: string; character_id: number; store_id: number }>('SELECT * FROM carts WHERE id = ?' + ctx.db.forUpdate, [
    cartId,
  ]);
  if (!cart || cart.status !== 'submitted') {
    throw new UserError('That cart has already been handled.');
  }
  const purse = await lockPurse(ctx, Number(cart.character_id));
  const char = purse.char;
  const storeName = String(await ctx.db.val('SELECT name FROM stores WHERE id = ?', [cart.store_id]));
  const lines = await ctx.db.all<{
    id: number;
    item_id: number;
    notes: string;
    quantity: number;
    unit_price_cp: number;
    list_price_cp: number | null;
    name: string;
    category_slug: string;
  }>(
    `SELECT ci.*, i.name, cat.slug AS category_slug
       FROM cart_items ci JOIN items i ON i.id = ci.item_id JOIN categories cat ON cat.id = i.category_id
      WHERE ci.cart_id = ?`,
    [cartId],
  );
  if (!lines.length) {
    throw new UserError('The cart is empty. Decline it instead.');
  }
  // What the others promised toward it, as it stands now. A party purse pays for everything itself.
  const pledges = purse.shared ? [] : await cartPledges(ctx, cartId, ctx.db.forUpdate);
  if (cartSignature(lines, pledges) !== seen) {
    throw new CartChanged('This cart changed since you opened it. Check it again before approving.');
  }
  const total = lines.reduce((sum, l) => sum + Number(l.quantity) * Number(l.unit_price_cp), 0);
  const shares = pledgeShares(total, pledges);
  const owed = total - shares.reduce((sum, p) => sum + p.pays_cp, 0);
  if (owed > purse.coin) {
    const short = coins(owed - purse.coin);
    throw new UserError(
      purse.shared ? `The party purse is short ${short}. Adjust the cart or the purse first.` : `${char.name} is short ${short}. Adjust the cart or their purse first.`,
    );
  }
  for (const l of lines) {
    const label = namedWithNotes(l.name, l.notes);
    const stock = await ctx.db.one<{ id: number; quantity: number | null }>(
      'SELECT id, quantity FROM store_stock WHERE store_id = ? AND item_id = ? AND notes = ?' + ctx.db.forUpdate,
      [cart.store_id, l.item_id, l.notes],
    );
    if (!stock) {
      throw new UserError(`${label} is no longer sold here. Set its quantity to 0 first.`);
    }
    if (stock.quantity !== null) {
      if (Number(stock.quantity) < Number(l.quantity)) {
        throw new UserError(`Only ${Number(stock.quantity)} × ${label} left in stock.`);
      }
      await ctx.db.run('UPDATE store_stock SET quantity = quantity - ? WHERE id = ?', [l.quantity, stock.id]);
    }
    const haggled =
      l.list_price_cp !== null ? `, for ${coins(Number(l.unit_price_cp))} each (listed at ${coins(Number(l.list_price_cp))})` : '';
    // A service is paid for and remembered in the history, but there's nothing to put in the pack.
    if (l.category_slug === SERVICE_SLUG) {
      await logInventory(ctx, Number(char.id), 'service', { item: l, qty: Number(l.quantity), notes: l.notes, detail: 'Hired at ' + storeName + haggled });
    } else {
      const landed = await addToInventory(ctx, Number(char.id), Number(l.item_id), Number(l.quantity), l.notes);
      await logInventory(ctx, Number(char.id), 'purchase', {
        item: landed,
        qty: landed.qty,
        notes: l.notes,
        detail: asLanded('Bought at ' + storeName, landed) + haggled,
      });
    }
  }
  await collectPledges(ctx, cartId, purse, shares, storeName);
  await changePurse(ctx, purse, -total, 'purchase', 'Paid at ' + storeName, `Paid at ${storeName}, for ${char.name}`);
  await ctx.db.run("UPDATE carts SET status = 'approved', decided_at = ? WHERE id = ?", [now(), cartId]);
}

/** A cart waiting on the DM, as the dashboard lists it. */
export interface PendingCart {
  id: number;
  character_name: string;
  store_name: string;
  submitted_at: string;
  total_cp: number;
  unit_count: number;
}

/** The carts players in the current campaign have sent, oldest first, with their totals. */
export async function pendingCarts(ctx: Ctx): Promise<PendingCart[]> {
  return ctx.db.all<PendingCart>(
    `SELECT c.id, ch.name AS character_name, s.name AS store_name, c.submitted_at,
            COALESCE(SUM(ci.quantity * ci.unit_price_cp), 0) AS total_cp,
            COALESCE(SUM(ci.quantity), 0) AS unit_count
       FROM carts c
       JOIN characters ch ON ch.id = c.character_id
       JOIN stores s ON s.id = c.store_id
       LEFT JOIN cart_items ci ON ci.cart_id = c.id
      WHERE c.status = 'submitted' AND ch.campaign_id = ?
      GROUP BY c.id, ch.name, s.name, c.submitted_at
      ORDER BY c.submitted_at`,
    [await campaignId(ctx)],
  );
}

/** A line of a cart, with its item's name. */
export interface LockedLine {
  id: number;
  cart_id: number;
  notes: string;
  quantity: number;
  unit_price_cp: number;
  list_price_cp: number | null;
  name: string;
}

/** A line of a cart a character in the current campaign sent, or null. */
export async function cartLineInCampaign(ctx: Ctx, lineId: number): Promise<LockedLine | null> {
  return ctx.db.one<LockedLine>(
    `SELECT ci.*, i.name FROM cart_items ci JOIN items i ON i.id = ci.item_id
       JOIN carts c ON c.id = ci.cart_id JOIN characters ch ON ch.id = c.character_id
      WHERE ci.id = ? AND ch.campaign_id = ?`,
    [lineId, await campaignId(ctx)],
  );
}

/** Lock a cart and one of its lines, inside a transaction: the cart's status, and the line (null once it's gone). */
export async function lockCartLine(ctx: TxCtx, cartId: number, lineId: number): Promise<{ status: unknown; line: LockedLine | null }> {
  const status = await ctx.db.val('SELECT status FROM carts WHERE id = ?' + ctx.db.forUpdate, [cartId]);
  const line = await ctx.db.one<LockedLine>('SELECT * FROM cart_items WHERE id = ?' + ctx.db.forUpdate, [lineId]);
  return { status, line };
}

/** Decline a cart the player sent, with the DM's note. */
export async function declineCart(ctx: Ctx, cartId: number, dmNote: string): Promise<void> {
  await ctx.db.run("UPDATE carts SET status = 'declined', dm_note = ?, decided_at = ? WHERE id = ? AND status = 'submitted'", [dmNote, now(), cartId]);
}

/** Change how many of a line a sent cart holds, keeping the price it has, haggled or not. */
export async function setSentLineQty(ctx: Ctx, lineId: number, quantity: number): Promise<void> {
  await ctx.db.run('UPDATE cart_items SET quantity = ? WHERE id = ?', [quantity, lineId]);
}

/** Set what one of a line costs, and the listed price it was haggled down (or up) from, or null for none. */
export async function setCartLinePrice(ctx: Ctx, lineId: number, unitPriceCp: number, listPriceCp: number | null): Promise<void> {
  await ctx.db.run('UPDATE cart_items SET unit_price_cp = ?, list_price_cp = ? WHERE id = ?', [unitPriceCp, listPriceCp, lineId]);
}
