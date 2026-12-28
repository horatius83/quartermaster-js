// The player's shops: browsing a store's wares, filling a cart, sending it to the DM and taking it back.

import type { Ctx } from '../http/context.js';
import { mergeTags, filterTags } from '../lib/text.js';
import { activeCart, addOneToCart, cartDetail, cartLineWithCart, deleteCartLine, reopenCart, setCartLineQty, submitCart } from '../repo/carts.js';
import { characterById, playerNames } from '../repo/characters.js';
import { havingTags, withItemTags } from '../repo/items.js';
import { setPool } from '../repo/pools.js';
import { sharesPurse, spendableCp } from '../repo/purse.js';
import { lockStore, removeUnsoldFromCart, repriceOpenCart, shelfStockFor, type Store, storesForCharacter, storeWares } from '../repo/stores.js';
import type { Character } from '../repo/types.js';
import { noShopsView, shopCart, shopView, shopWares } from '../views/player/shop.js';

/** The store, if this character may shop in it right now. */
async function playerStore(ctx: Ctx, char: Character, storeId: number): Promise<Store> {
  return (await storesForCharacter(ctx, Number(char.id))).find((s) => Number(s.id) === storeId) ?? (await ctx.abort(404, 'That shop is closed to you.'));
}

/** Whether there's anyone to ask to chip in: another player in the party, each with a purse of their own. */
async function canPool(ctx: Ctx, char: Character): Promise<boolean> {
  return !(await sharesPurse(ctx)) && (await playerNames(ctx)).some((c) => Number(c.id) !== Number(char.id));
}

/** Answer with the character's cart for the store. */
async function cartPanel(ctx: Ctx, char: Character, store: Store): Promise<never> {
  const cart = await activeCart(ctx, Number(char.id), Number(store.id));
  const fresh = (await characterById(ctx, Number(char.id))) ?? char;
  ctx.fragment(
    shopCart(ctx, {
      store,
      cart: cart ? await cartDetail(ctx, Number(cart.id)) : null,
      coin: await spendableCp(ctx, fresh),
      shared: await sharesPurse(ctx),
      canPool: await canPool(ctx, char),
    }),
  );
}

export async function shopIndex(ctx: Ctx): Promise<void> {
  const char = ctx.character;
  const stores = await storesForCharacter(ctx, Number(char.id));
  if (!stores.length) {
    await ctx.page(noShopsView(ctx), 'Shops', 'shop');
  }
  ctx.redirect(`/shop/${Number(stores[0]!.id)}`);
}

export async function shop(ctx: Ctx, storeId: number): Promise<void> {
  const char = ctx.character;
  const store = await playerStore(ctx, char, storeId);
  const cat = ctx.getStr('cat', 30);
  const tags = filterTags(ctx.query);

  // Only the lines this character sees, at what they pay here.
  const stock = await withItemTags(ctx, await storeWares(ctx, storeId, Number(char.id)), 'item_id', Number(char.campaign_id));
  const inCategory = cat === '' ? stock : stock.filter((w) => w.category_slug === cat);
  const shown = havingTags(inCategory, tags);

  // So no pick leads nowhere, the categories on offer have wares with the picked tags, and the tags on offer are on
  // the wares showing. The current category and tags stay listed too, so they can be undone.
  const catsHere = new Map<string, string>();
  for (const w of stock) {
    if (w.category_slug === cat || tags.every((t) => w.tags.includes(t))) {
      catsHere.set(w.category_slug, w.category);
    }
  }

  const wares = { store, wares: shown, catsHere, cat, tags, tagsHere: mergeTags(tags, ...shown.map((w) => w.tags)) };
  if (ctx.htmxTarget === 'wares') {
    ctx.fragment(shopWares(ctx, wares));
  }

  const cart = await activeCart(ctx, Number(char.id), storeId);
  const view = shopView(ctx, {
    ...wares,
    stores: await storesForCharacter(ctx, Number(char.id)),
    cart: cart ? await cartDetail(ctx, Number(cart.id)) : null,
    coin: await spendableCp(ctx, char),
    shared: await sharesPurse(ctx),
    canPool: await canPool(ctx, char),
  });
  await ctx.page(view, store.name, 'shop');
}

export async function shopAdd(ctx: Ctx, storeId: number): Promise<void> {
  const char = ctx.character;
  const store = await playerStore(ctx, char, storeId);
  const label = await ctx.transaction((ctx) => addOneToCart(ctx, Number(char.id), storeId, ctx.postInt('stock_id')));
  ctx.toast(`Added ${label} to your cart.`);
  await cartPanel(ctx, char, store);
}

export async function shopLineQty(ctx: Ctx, lineId: number): Promise<void> {
  const char = ctx.character;
  const line = await cartLineWithCart(ctx, lineId);
  if (!line || Number(line.character_id) !== Number(char.id)) {
    return ctx.abort(404, 'That line is gone.');
  }
  const store = await playerStore(ctx, char, Number(line.store_id));
  if (line.status !== 'open') {
    ctx.htmxFail('Your cart is with the DM. Withdraw it to make changes.');
  }
  const newQty = Number(line.quantity) + (ctx.postDelta() ?? ctx.htmxFail('Change the count by a whole number.'));
  if (newQty <= 0) {
    await deleteCartLine(ctx, lineId);
  } else {
    // Only lines still on the shelf for this character can grow (a cart back from the DM may hold others).
    const stock = await shelfStockFor(ctx, Number(line.store_id), Number(line.item_id), line.notes, Number(char.id));
    if (!stock && newQty > Number(line.quantity)) {
      ctx.htmxFail('That item is no longer for sale.');
    }
    if (stock && stock.quantity !== null && newQty > Number(stock.quantity)) {
      ctx.htmxFail(`Only ${Number(stock.quantity)} in stock.`);
    }
    await setCartLineQty(ctx, lineId, newQty);
  }
  await cartPanel(ctx, char, store);
}

export async function shopSubmit(ctx: Ctx, storeId: number): Promise<void> {
  const char = ctx.character;
  const store = await playerStore(ctx, char, storeId);
  const cart = await activeCart(ctx, Number(char.id), storeId);
  if (!cart || cart.status !== 'open' || !(await cartDetail(ctx, Number(cart.id)))?.lines.length) {
    ctx.htmxFail('Add something to your cart first.');
  }
  await submitCart(ctx, Number(cart.id), storeId, Number(char.id), ctx.postStr('player_note', 500));
  ctx.toast('Sent to your DM. Coin is only spent once they approve.');
  await cartPanel(ctx, char, store);
}

/** Ask the party to chip in on the cart (on=1), or stop asking. Either works while it's with the DM too. */
export async function shopPool(ctx: Ctx, storeId: number): Promise<void> {
  const char = ctx.character;
  const store = await playerStore(ctx, char, storeId);
  const on = ctx.postInt('on') === 1;
  await setPool(ctx, Number(char.id), storeId, on);
  ctx.toast(on ? 'Your party can see this cart now, and chip in.' : 'Your party can’t see this cart any more. You’ll pay for it all yourself.');
  await cartPanel(ctx, char, store);
}

export async function shopWithdraw(ctx: Ctx, storeId: number): Promise<void> {
  const char = ctx.character;
  const store = await playerStore(ctx, char, storeId);
  const cart = await activeCart(ctx, Number(char.id), storeId);
  if (!cart || cart.status !== 'submitted') {
    ctx.htmxFail('There is nothing waiting on the DM.');
  }
  const cartId = Number(cart.id);
  const charId = Number(char.id);
  const result = await ctx.transaction(async (ctx) => {
    await lockStore(ctx, storeId);
    if (!(await reopenCart(ctx, cartId))) {
      return null; // The DM got to it first.
    }
    // While it was with the DM, they may have pulled or hidden things in it, or changed the shelf prices, a sale
    // or what this character pays here. It comes back as an open cart would be now.
    const gone = await removeUnsoldFromCart(ctx, cartId);
    const repriced = (await repriceOpenCart(ctx, storeId, charId)) > 0;
    return { gone, repriced };
  });
  if (!result) {
    ctx.htmxFail('There is nothing waiting on the DM.');
  }
  const { gone, repriced } = result;
  ctx.toast(
    'Cart withdrawn. You can change it now.' +
      (gone
        ? ' ' + (gone === 1 ? 'One thing in it is no longer for sale, so it was' : `${gone} things in it are no longer for sale, so they were`) + ' taken out.'
        : '') +
      (repriced ? ' Its prices have changed since you sent it.' : ''),
  );
  await cartPanel(ctx, char, store);
}
