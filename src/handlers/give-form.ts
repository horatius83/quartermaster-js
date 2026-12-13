// The give form (views/partials/items.ts) is on three pages: a character's pack, the party stash and a loot haul.

import type { Ctx } from '../http/context.js';
import { parsePrice } from '../lib/money.js';
import { campaignRuleset } from '../repo/campaigns.js';
import { categoryById, findOrCreateItem, itemByName, SERVICE_SLUG } from '../repo/items.js';
import type { Item } from '../repo/types.js';

/** The item, quantity and notes posted on a give form, finding the item in the catalog or adding it. */
export async function postedGive(ctx: Ctx): Promise<[Item, number, string]> {
  const name = ctx.postStr('item', 150);
  if (name === '') {
    ctx.htmxFail('Type the name of the item to give.');
  }
  // A service has nothing to carry: it's only bought at a store. Checked before a new item goes in the catalog.
  const known = await itemByName(ctx, name, await campaignRuleset(ctx));
  const categoryId = known ? Number(known.category_id) : ctx.postInt('category_id');
  if ((await categoryById(ctx, categoryId))?.slug === SERVICE_SLUG) {
    ctx.htmxFail(`${known?.name ?? name} is a service, which can’t be put in a pack or the stash. Stock it in a store instead.`);
  }
  const item = await findOrCreateItem(ctx, name, categoryId, ctx.postFloat('weight'), parsePrice(ctx.postStr('price', 40)) ?? 0);
  return [item, Math.max(1, ctx.postInt('quantity', 1)), ctx.postStr('notes', 255)];
}
