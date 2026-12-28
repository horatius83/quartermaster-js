// Pooling coin on a purchase: a player asks the party to chip in on their cart, and the others promise some of its cost.
// A promise moves no coin. When the DM approves the cart, each share goes to the buyer, who then pays the whole price at
// what they're charged. So the others can help with things they can't see, at shops they can't use.

import type { Ctx, TxCtx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { coins } from '../lib/money.js';
import { now } from '../lib/text.js';
import { campaignId } from './campaigns.js';
import { activeCart, cartDetail, type CartDetail, type PledgeShare } from './carts.js';
import { changePurse, lockPurse, MAX_PURSE_CP, sharesPurse, type LockedPurse } from './purse.js';
import type { Character } from './types.js';

/**
 * Carts c (of characters ch, at stores s) in the campaign whose players are asking for help with them. One still being
 * filled at a shop that has since closed to its player is left out, as they can't get back to it to send it or stop
 * asking. Takes the campaign's id; add a condition on c.character_id.
 */
const POOLED_SQL = `FROM cart_pools cp
       JOIN carts c ON c.id = cp.cart_id
       JOIN characters ch ON ch.id = c.character_id
       JOIN stores s ON s.id = c.store_id
      WHERE ch.campaign_id = ?
        AND (c.status = 'submitted'
             OR (c.status = 'open' AND s.is_open = 1
                 AND (s.restricted = 0 OR EXISTS (SELECT 1 FROM store_access a WHERE a.store_id = s.id AND a.character_id = c.character_id))))`;

/** The carts another player is asking for help with: takes the campaign's id, then the id of the character looking. */
const ASKING_SQL = POOLED_SQL + ' AND c.character_id <> ?';

const MY_PLEDGE_SQL = 'EXISTS (SELECT 1 FROM cart_pledges p WHERE p.cart_id = c.id AND p.character_id = ?)';

async function details(ctx: Ctx, rows: { id: number }[]): Promise<CartDetail[]> {
  const carts: CartDetail[] = [];
  for (const { id } of rows) {
    const cart = await cartDetail(ctx, Number(id));
    if (cart) carts.push(cart);
  }
  return carts;
}

/** The carts a character can chip in on, and any they already promised coin toward, the latest asked first. */
export async function cartsAsking(ctx: Ctx, characterId: number): Promise<CartDetail[]> {
  if (await sharesPurse(ctx)) return [];
  const campaign = await campaignId(ctx);
  const asking = await ctx.db.all<{ id: number }>(`SELECT c.id ${ASKING_SQL} ORDER BY cp.created_at DESC, c.id DESC`, [campaign, characterId]);
  const promised = await ctx.db.all<{ id: number }>(
    `SELECT c.id FROM carts c WHERE c.status IN ('open','submitted') AND ${MY_PLEDGE_SQL} ORDER BY c.id DESC`,
    [characterId],
  );
  const listed = new Set(asking.map((c) => Number(c.id)));
  return details(ctx, [...asking, ...promised.filter((c) => !listed.has(Number(c.id)))]);
}

/** A character's own carts that they're asking the party to chip in on, the latest asked first. */
export async function myCartsAsking(ctx: Ctx, characterId: number): Promise<CartDetail[]> {
  if (await sharesPurse(ctx)) return [];
  return details(
    ctx,
    await ctx.db.all<{ id: number }>(`SELECT c.id ${POOLED_SQL} AND c.character_id = ? ORDER BY cp.created_at DESC, c.id DESC`, [
      await campaignId(ctx),
      characterId,
    ]),
  );
}

/** The last settled carts a character promised coin toward, newest first. */
export async function cartsHelped(ctx: Ctx, characterId: number, limit = 8): Promise<CartDetail[]> {
  return details(
    ctx,
    await ctx.db.all<{ id: number }>(
      `SELECT c.id FROM carts c WHERE c.status IN ('approved','declined') AND ${MY_PLEDGE_SQL} ORDER BY c.decided_at DESC, c.id DESC LIMIT ${Math.trunc(limit)}`,
      [characterId],
    ),
  );
}

/** Carts that still need coin and that the character hasn't chipped in on, for the player's badge. */
export async function cartsAskingCount(ctx: Ctx, characterId: number): Promise<number> {
  if (await sharesPurse(ctx)) return 0;
  return Number(
    await ctx.db.val(
      `SELECT COUNT(*) ${ASKING_SQL} AND NOT ${MY_PLEDGE_SQL}
          AND (SELECT COALESCE(SUM(ci.quantity * ci.unit_price_cp), 0) FROM cart_items ci WHERE ci.cart_id = c.id)
            > (SELECT COALESCE(SUM(p.amount_cp), 0) FROM cart_pledges p WHERE p.cart_id = c.id)`,
      [await campaignId(ctx), characterId, characterId],
    ),
  );
}

/**
 * Lock a cart inside a transaction, the first thing anything here does, as approving it does too. So promises to the
 * same cart queue up, and none can land on one that's being approved. Null once it's settled or gone.
 */
async function lockActiveCart(ctx: TxCtx, cartId: number): Promise<{ id: number } | null> {
  const cart = await ctx.db.one<{ id: number; status: string }>('SELECT id, status FROM carts WHERE id = ?' + ctx.db.forUpdate, [cartId]);
  return cart && (cart.status === 'open' || cart.status === 'submitted') ? cart : null;
}

/** Ask the party to chip in on a character's cart at a store, or stop asking, which drops what they promised. */
export async function setPool(ctx: Ctx, characterId: number, storeId: number, on: boolean): Promise<void> {
  const active = await activeCart(ctx, characterId, storeId);
  const db = ctx.db;
  await ctx.transaction(async (ctx) => {
    const locked = active && (await lockActiveCart(ctx, Number(active.id)));
    const cart = locked && (await cartDetail(ctx, Number(locked.id)));
    if (!cart) {
      throw new UserError(active ? 'Your DM has already settled that cart.' : 'Add something to your cart first.');
    }
    if (!on) {
      await db.run('DELETE FROM cart_pools WHERE cart_id = ?', [cart.id]);
      return;
    }
    if (await sharesPurse(ctx)) {
      throw new UserError('Your party shares one purse, so it already pays for everyone’s carts.');
    }
    if (!cart.lines.length) {
      throw new UserError('Add something to your cart first.');
    }
    if (!cart.pooled) {
      await db.run('INSERT INTO cart_pools (cart_id, created_at) VALUES (?, ?)', [cart.id, now()]);
    }
  });
}

/** Promise coin toward another player's cart, in place of anything this character promised it before. Returns the cart. */
export async function pledgeTo(ctx: Ctx, char: Character, cartId: number, amount: number): Promise<CartDetail> {
  const db = ctx.db;
  const charId = Number(char.id);
  return ctx.transaction(async (ctx) => {
    const locked = await lockActiveCart(ctx, cartId);
    const purse = await lockPurse(ctx, charId);
    const cart = locked && (await cartDetail(ctx, cartId));
    if (purse.shared) {
      throw new UserError('Your party shares one purse, so it already pays for everyone’s carts.');
    }
    if (!cart || !cart.pooled) {
      throw new UserError('That cart isn’t asking for help any more.');
    }
    if (Number(cart.character_id) === charId) {
      throw new UserError('That’s your own cart. You pay whatever the others don’t.');
    }
    const others = cart.pledges.filter((p) => p.character_id !== charId).reduce((sum, p) => sum + p.amount_cp, 0);
    const left = cart.total_cp - others;
    if (left <= 0) {
      throw new UserError(`${cart.character_name}’s cart is already covered.`);
    }
    if (amount > left) {
      throw new UserError(`${cart.character_name}’s cart only needs ${coins(left)} more.`);
    }
    if (amount > purse.coin) {
      throw new UserError(`You only have ${coins(purse.coin)}.`);
    }
    if (cart.pledges.some((p) => p.character_id === charId)) {
      await db.run('UPDATE cart_pledges SET amount_cp = ? WHERE cart_id = ? AND character_id = ?', [amount, cartId, charId]);
    } else {
      await db.run('INSERT INTO cart_pledges (cart_id, character_id, amount_cp, created_at) VALUES (?, ?, ?, ?)', [cartId, charId, amount, now()]);
    }
    return cart;
  });
}

/** Take back what a character promised toward a cart, while the DM hasn't settled it. Returns how much that was. */
export async function takeBackPledge(ctx: Ctx, characterId: number, cartId: number): Promise<number> {
  const db = ctx.db;
  return ctx.transaction(async (ctx) => {
    const locked = await lockActiveCart(ctx, cartId);
    const amount = await db.val('SELECT amount_cp FROM cart_pledges WHERE cart_id = ? AND character_id = ?', [cartId, characterId]);
    if (amount === null) {
      throw new UserError('You haven’t promised anything toward that cart.');
    }
    if (!locked) {
      throw new UserError('Your DM has already settled that cart.');
    }
    await db.run('DELETE FROM cart_pledges WHERE cart_id = ? AND character_id = ?', [cartId, characterId]);
    return Number(amount);
  });
}

/**
 * Hand everyone's share of an approved cart to its buyer, whose purse lockPurse() locked, before they pay the whole
 * price. Each purse's history says who gave what to whom, and the promises become what was really paid. Throws
 * UserError when someone no longer has what they promised.
 */
export async function collectPledges(ctx: TxCtx, cartId: number, buyer: LockedPurse, pledges: readonly PledgeShare[], storeName: string): Promise<void> {
  const pooled = pledges.reduce((sum, p) => sum + p.pays_cp, 0);
  if (buyer.coin + pooled > MAX_PURSE_CP) {
    throw new UserError(`${buyer.char.name}’s purse can’t hold that much coin.`);
  }
  for (const p of pledges) {
    const giver = await lockPurse(ctx, p.character_id);
    if (p.pays_cp > giver.coin) {
      throw new UserError(`${p.name} promised ${coins(p.pays_cp)} but only has ${coins(giver.coin)}. Ask them to change it, or adjust their purse first.`);
    }
    if (p.pays_cp > 0) {
      await changePurse(ctx, giver, -p.pays_cp, 'chip_in', `To ${buyer.char.name}, for their cart at ${storeName}`, '');
      await changePurse(ctx, buyer, p.pays_cp, 'chip_in', `From ${p.name}, for the cart at ${storeName}`, '');
    }
    await ctx.db.run('UPDATE cart_pledges SET amount_cp = ? WHERE cart_id = ? AND character_id = ?', [p.pays_cp, cartId, p.character_id]);
  }
}
