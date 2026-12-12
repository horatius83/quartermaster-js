import { requireDm } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { namedWithNotes, now } from '../lib/text.js';
import { campaignId } from '../repo/campaigns.js';
import { cartDetail, cartPledges, cartSignature, cartsWhere, pledgeShares, type CartDetail } from '../repo/carts.js';
import { pendingCartCount } from '../repo/counts.js';
import { addToInventory, asLanded } from '../repo/inventory.js';
import { SERVICE_SLUG } from '../repo/items.js';
import { logInventory } from '../repo/log.js';
import { collectPledges } from '../repo/pools.js';
import { changePurse, lockPurse, MAX_SALE_CP } from '../repo/purse.js';
import { cartCard, cartsView } from '../views/dm/carts.js';
import { badge } from '../views/partials/common.js';
import { orFail } from './inventory.js';

export async function dmCarts(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const view = cartsView(ctx, {
    pending: await cartsWhere(ctx, "('submitted')", 'c.submitted_at, c.id'),
    recent: await cartsWhere(ctx, "('approved','declined')", 'c.decided_at DESC, c.id DESC', 6),
  });
  await ctx.page(view, 'Cart review', 'carts');
}

async function submittedCartOrFail(ctx: Ctx, cartId: number): Promise<CartDetail> {
  const cart = (await cartDetail(ctx, cartId)) ?? (await ctx.abort(404, 'No such cart.'));
  if (cart.status !== 'submitted') {
    ctx.htmxFail('That cart has already been handled.');
  }
  return cart;
}

/** Approving a cart whose lines changed since the DM's page showed them. */
class CartChanged extends UserError {}

/** Answer with the cart's card and the sidebar's count of carts waiting. */
async function cartCardWithBadge(ctx: Ctx, cartId: number, message: string): Promise<never> {
  ctx.toast(message);
  ctx.fragment(html`${cartCard(ctx, (await cartDetail(ctx, cartId))!)}
${badge({ id: 'cart-badge', count: await pendingCartCount(ctx) })}`);
}

export async function dmCartApprove(ctx: Ctx, cartId: number): Promise<void> {
  await requireDm(ctx);
  await submittedCartOrFail(ctx, cartId);
  const seen = ctx.postStr('seen', 2000);
  const db = ctx.db;
  try {
    await db.transaction(async () => {
      // Lock the cart and the purse so two clicks can't spend the same coin twice.
      const cart = await db.one<{ id: number; status: string; character_id: number; store_id: number }>('SELECT * FROM carts WHERE id = ?' + db.forUpdate, [
        cartId,
      ]);
      if (!cart || cart.status !== 'submitted') {
        throw new UserError('That cart has already been handled.');
      }
      const purse = await lockPurse(ctx, Number(cart.character_id));
      const char = purse.char;
      const storeName = String(await db.val('SELECT name FROM stores WHERE id = ?', [cart.store_id]));
      const lines = await db.all<{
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
      const pledges = purse.shared ? [] : await cartPledges(ctx, cartId, true);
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
        const stock = await db.one<{ id: number; quantity: number | null }>(
          'SELECT id, quantity FROM store_stock WHERE store_id = ? AND item_id = ? AND notes = ?' + db.forUpdate,
          [cart.store_id, l.item_id, l.notes],
        );
        if (!stock) {
          throw new UserError(`${label} is no longer sold here. Set its quantity to 0 first.`);
        }
        if (stock.quantity !== null) {
          if (Number(stock.quantity) < Number(l.quantity)) {
            throw new UserError(`Only ${Number(stock.quantity)} × ${label} left in stock.`);
          }
          await db.run('UPDATE store_stock SET quantity = quantity - ? WHERE id = ?', [l.quantity, stock.id]);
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
      await db.run("UPDATE carts SET status = 'approved', decided_at = ? WHERE id = ?", [now(), cartId]);
    });
  } catch (e) {
    if (e instanceof CartChanged) {
      // Show the cart as it is now, so the DM sees what changed.
      ctx.toast(e.message, 'error');
      ctx.fragment(cartCard(ctx, (await cartDetail(ctx, cartId))!));
    }
    if (e instanceof UserError) {
      ctx.htmxFail(e.message);
    }
    throw e;
  }
  const cart = (await cartDetail(ctx, cartId))!;
  await cartCardWithBadge(
    ctx,
    cartId,
    Number(cart.shared_purse)
      ? `Approved. The party purse paid ${coins(cart.total_cp)} for ${cart.character_name}’s cart.`
      : `Approved. ${cart.character_name} paid ${coins(cart.total_cp)}${chippedInText(cart)}.`,
  );
}

/** ", 20 gp of it from Mira and 5 gp from Tor", or nothing when nobody chipped in. */
function chippedInText(cart: CartDetail): string {
  const from = cart.pledges.filter((p) => p.pays_cp > 0).map((p, i) => `${coins(p.pays_cp)}${i === 0 ? ' of it' : ''} from ${p.name}`);
  return from.length ? ', ' + [from.slice(0, -1).join(', '), from[from.length - 1]].filter((s) => s !== '').join(' and ') : '';
}

export async function dmCartDecline(ctx: Ctx, cartId: number): Promise<void> {
  await requireDm(ctx);
  const cart = await submittedCartOrFail(ctx, cartId);
  await ctx.db.run("UPDATE carts SET status = 'declined', dm_note = ?, decided_at = ? WHERE id = ? AND status = 'submitted'", [
    ctx.postStr('dm_note', 500),
    now(),
    cartId,
  ]);
  await cartCardWithBadge(ctx, cartId, `Declined ${cart.character_name}’s cart.`);
}

interface LockedLine {
  id: number;
  cart_id: number;
  notes: string;
  quantity: number;
  unit_price_cp: number;
  list_price_cp: number | null;
  name: string;
}

/**
 * Change a line of a cart waiting on the DM, with the cart locked as Approve locks it, so a change can't land on a cart
 * that was approved or withdrawn a moment before. change gets the line, read again under the lock. Answers with the card.
 */
async function changeSubmittedLine(ctx: Ctx, lineId: number, change: (line: LockedLine) => Promise<void>): Promise<never> {
  const line =
    (await ctx.db.one<LockedLine>(
      `SELECT ci.*, i.name FROM cart_items ci JOIN items i ON i.id = ci.item_id
         JOIN carts c ON c.id = ci.cart_id JOIN characters ch ON ch.id = c.character_id
        WHERE ci.id = ? AND ch.campaign_id = ?`,
      [lineId, await campaignId(ctx)],
    )) ?? (await ctx.abort(404, 'That line is gone.'));
  await submittedCartOrFail(ctx, Number(line.cart_id));
  const db = ctx.db;
  await orFail(ctx, () =>
    db.transaction(async () => {
      const status = await db.val('SELECT status FROM carts WHERE id = ?' + db.forUpdate, [line.cart_id]);
      const locked = await db.one<LockedLine>('SELECT * FROM cart_items WHERE id = ?' + db.forUpdate, [line.id]);
      if (status !== 'submitted' || !locked) {
        throw new UserError('That cart has already been handled.');
      }
      await change({ ...locked, name: line.name });
    }),
  );
  ctx.fragment(cartCard(ctx, (await cartDetail(ctx, Number(line.cart_id)))!));
}

/** DM adjusts a quantity in a submitted cart (0 removes the line). The line keeps the price it has, haggled or not. */
export async function dmCartItemQty(ctx: Ctx, lineId: number): Promise<void> {
  await requireDm(ctx);
  // Nothing numeric typed (an emptied field) keeps the quantity it has.
  const typed = ctx.postInt('quantity', Number.NaN);
  await changeSubmittedLine(ctx, lineId, async (line) => {
    const qty = Number.isNaN(typed) ? Number(line.quantity) : Math.max(0, typed);
    if (qty === 0) {
      await ctx.db.run('DELETE FROM cart_items WHERE id = ?', [line.id]);
    } else {
      await ctx.db.run('UPDATE cart_items SET quantity = ? WHERE id = ?', [qty, line.id]);
    }
  });
}

/**
 * DM sets what one of a line costs in this cart alone, after haggling: the shelf keeps its price. list_price_cp keeps
 * the price the shop listed for the player when they sent it (on sale or not, at their share of it), and a blank price (or that price typed) puts the line back at it.
 */
export async function dmCartItemPrice(ctx: Ctx, lineId: number): Promise<void> {
  await requireDm(ctx);
  const typed = ctx.postStr('price', 40);
  let price: number | null = null;
  if (typed !== '') {
    price = parsePrice(typed, true) ?? ctx.htmxFail('Type one price, such as 3 gp, 5 sp or 1 gp 5 sp.');
    if (price < 0) {
      ctx.htmxFail('A price can’t be below 0 gp.');
    }
    if (price > MAX_SALE_CP) {
      ctx.htmxFail(`The price can be at most ${coins(MAX_SALE_CP)}.`);
    }
  }
  await changeSubmittedLine(ctx, lineId, async (line) => {
    const listed = Number(line.list_price_cp ?? line.unit_price_cp);
    const set = price ?? listed;
    await ctx.db.run('UPDATE cart_items SET unit_price_cp = ?, list_price_cp = ? WHERE id = ?', [set, set === listed ? null : listed, line.id]);
    if (set !== Number(line.unit_price_cp)) {
      const label = namedWithNotes(line.name, line.notes);
      ctx.toast(set === listed ? `${label} is back at its listed price, ${coins(set)} each.` : `${label} now costs ${coins(set)} each, in this cart only.`);
    }
  });
}
