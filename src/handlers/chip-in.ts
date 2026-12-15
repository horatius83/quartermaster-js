// The player's Chip in page: their own carts asking for help, and promising coin toward carts others in the party asked
// for help with, and taking it back.

import type { Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { coins, parsePrice } from '../lib/money.js';
import { cartsAsking, cartsHelped, myCartsAsking, pledgeTo, takeBackPledge } from '../repo/pools.js';
import { sharesPurse, spendableCp } from '../repo/purse.js';
import { chipInView } from '../views/player/chip-in.js';

export async function chipIn(ctx: Ctx): Promise<void> {
  const char = ctx.character;
  const charId = Number(char.id);
  const view = chipInView(ctx, {
    char,
    coin: await spendableCp(ctx, char),
    mine: await myCartsAsking(ctx, charId),
    asking: await cartsAsking(ctx, charId),
    helped: await cartsHelped(ctx, charId),
    shared: await sharesPurse(ctx),
  });
  await ctx.page(view, 'Chip in', 'chip-in');
}

function back(ctx: Ctx, message: string, kind: 'ok' | 'error' = 'ok'): never {
  ctx.flash(message, kind);
  ctx.redirect('/chip-in');
}

/** Run fn, sending a refusal (UserError) back to the page as an error. */
async function orBack<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) back(ctx, e.message, 'error');
    throw e;
  }
}

/** Promise coin toward a cart, or change what was promised. */
export async function chipInPledge(ctx: Ctx, cartId: number): Promise<void> {
  const char = ctx.character;
  const amount = parsePrice(ctx.postStr('amount', 40), true);
  if (amount === null || amount <= 0) {
    back(ctx, 'Write how much you’ll chip in, like “20 gp” or “1 gp 5 sp”.', 'error');
  }
  const cart = await orBack(ctx, () => pledgeTo(ctx, char, cartId, amount));
  back(ctx, `You promised ${coins(amount)} toward ${cart.character_name}’s cart. It stays in your purse until your DM approves.`);
}

export async function chipInWithdraw(ctx: Ctx, cartId: number): Promise<void> {
  const char = ctx.character;
  const amount = await orBack(ctx, () => takeBackPledge(ctx, Number(char.id), cartId));
  back(ctx, `Took back the ${coins(amount)} you promised.`);
}
