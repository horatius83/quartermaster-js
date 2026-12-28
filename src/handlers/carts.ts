import type { Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { namedWithNotes } from '../lib/text.js';
import { approveCart, CartChanged, cartDetail, type CartDetail, cartLineInCampaign, decidedCarts, declineCart, deleteCartLine, lockCartLine, type LockedLine, setCartLinePrice, setSentLineQty, submittedCarts } from '../repo/carts.js';
import { pendingCartCount } from '../repo/counts.js';
import { MAX_SALE_CP } from '../repo/purse.js';
import { cartCard, cartsView } from '../views/dm/carts.js';
import { badge } from '../views/partials/common.js';

export async function dmCarts(ctx: Ctx): Promise<void> {
  const view = cartsView(ctx, {
    pending: await submittedCarts(ctx),
    recent: await decidedCarts(ctx, 6),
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

/** Answer with the cart's card and the sidebar's count of carts waiting. */
async function cartCardWithBadge(ctx: Ctx, cartId: number, message: string): Promise<never> {
  ctx.toast(message);
  ctx.fragment(html`${cartCard(ctx, (await cartDetail(ctx, cartId))!)}
${badge({ id: 'cart-badge', count: await pendingCartCount(ctx) })}`);
}

export async function dmCartApprove(ctx: Ctx, cartId: number): Promise<void> {
  const sent = await submittedCartOrFail(ctx, cartId);
  const seen = ctx.postStr('seen', 2000);
  try {
    await ctx.transaction((ctx) => approveCart(ctx, sent, seen));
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
  const cart = await submittedCartOrFail(ctx, cartId);
  await declineCart(ctx, cartId, ctx.postStr('dm_note', 500));
  await cartCardWithBadge(ctx, cartId, `Declined ${cart.character_name}’s cart.`);
}

/**
 * Change a line of a cart waiting on the DM, with the cart locked as Approve locks it, so a change can't land on a cart
 * that was approved or withdrawn a moment before. change gets the line, read again under the lock. Answers with the card.
 */
async function changeSubmittedLine(ctx: Ctx, lineId: number, change: (line: LockedLine) => Promise<void>): Promise<never> {
  const line =
    (await cartLineInCampaign(ctx, lineId)) ?? (await ctx.abort(404, 'That line is gone.'));
  await submittedCartOrFail(ctx, Number(line.cart_id));
  await ctx.transaction(async (ctx) => {
    const { status, line: locked } = await lockCartLine(ctx, Number(line.cart_id), Number(line.id));
    if (status !== 'submitted' || !locked) {
      throw new UserError('That cart has already been handled.');
    }
    await change({ ...locked, name: line.name });
  });
  ctx.fragment(cartCard(ctx, (await cartDetail(ctx, Number(line.cart_id)))!));
}

/** DM adjusts a quantity in a submitted cart (0 removes the line). The line keeps the price it has, haggled or not. */
export async function dmCartItemQty(ctx: Ctx, lineId: number): Promise<void> {
  // Nothing numeric typed (an emptied field) keeps the quantity it has.
  const typed = ctx.postInt('quantity', Number.NaN);
  await changeSubmittedLine(ctx, lineId, async (line) => {
    const qty = Number.isNaN(typed) ? Number(line.quantity) : Math.max(0, typed);
    if (qty === 0) {
      await deleteCartLine(ctx, Number(line.id));
    } else {
      await setSentLineQty(ctx, Number(line.id), qty);
    }
  });
}

/**
 * DM sets what one of a line costs in this cart alone, after haggling: the shelf keeps its price. list_price_cp keeps
 * the price the shop listed for the player when they sent it (on sale or not, at their share of it), and a blank price (or that price typed) puts the line back at it.
 */
export async function dmCartItemPrice(ctx: Ctx, lineId: number): Promise<void> {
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
    await setCartLinePrice(ctx, Number(line.id), set, set === listed ? null : listed);
    if (set !== Number(line.unit_price_cp)) {
      const label = namedWithNotes(line.name, line.notes);
      ctx.toast(set === listed ? `${label} is back at its listed price, ${coins(set)} each.` : `${label} now costs ${coins(set)} each, in this cart only.`);
    }
  });
}
