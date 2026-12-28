// The give form (views/partials/items.ts) is on three pages: a character's pack, the party stash and a loot haul.

import type { Ctx, TxCtx } from '../http/context.js';
import { coins, parsePrice } from '../lib/money.js';
import { fmtDecimal2 } from '../lib/text.js';
import { campaignId, campaignRuleset } from '../repo/campaigns.js';
import { categoryById, findOrCreateItem, itemByName, SERVICE_SLUG, setCampaignValues, type ItemValues } from '../repo/items.js';
import type { Item } from '../repo/types.js';

const PRICE_FORMAT = 'Write the value like “15 gp”, “5 sp” or “1 gp 5 sp”, or leave it blank.';

/**
 * The Weight and Value the DM changed on a stock or give form for an item already in the catalog, where they differ
 * from what the campaign has: the changes to make to the campaign's values. assets/app.js lists the fields the DM
 * edited once the form showed this item in `changed`; any other field is left over from another name, or was sent
 * before the catalog's values were filled in, so it keeps the catalog's. A blank Value does too.
 */
export function postedValueChanges(ctx: Ctx, item: Item, opts: { price: boolean }): ItemValues {
  const changes: ItemValues = {};
  const changed = ctx.postStr('changed', 40).split(',');
  const weightText = ctx.postStr('weight', 20);
  const weight = ctx.postFloat('weight', -1);
  if (changed.includes('weight') && weightText !== '' && weight >= 0 && Math.round(weight * 100) !== Math.round(Number(item.weight) * 100)) {
    changes.weight = weight;
  }
  if (opts.price && changed.includes('price')) {
    const text = ctx.postStr('price', 40);
    const price = parsePrice(text);
    if (text !== '' && price === null) ctx.htmxFail(PRICE_FORMAT);
    if (price !== null && price !== Number(item.price_cp)) changes.priceCp = price;
  }
  return changes;
}

/** "Rope now weighs 5 lb and costs 2 gp in this campaign.", for what postedValueChanges() changed. */
export function valueChangeNote(name: string, changes: ItemValues): string {
  const parts: string[] = [];
  if (changes.weight !== undefined) parts.push(`weighs ${fmtDecimal2(changes.weight)} lb`);
  if (changes.priceCp !== undefined) parts.push(`is worth ${coins(changes.priceCp)}`);
  return parts.length ? `${name} now ${parts.join(' and ')} in this campaign.` : '';
}

/** What a give form asks for: the item, how many, its notes, and changes to the item's values (see postedGive). */
export interface PostedGive {
  item: Item;
  qty: number;
  notes: string;
  /** The Weight and Value changed for an item the catalog has, for applyGiveChanges(); empty when none. */
  changes: ItemValues;
  /** What applying them changes, for the toast, or "". */
  note: string;
}

/**
 * The item, quantity and notes posted on a give form, finding the item in the catalog or adding it to the campaign's
 * own. A Weight or Value changed for an item the catalog has is returned to become the campaign's own for it, everywhere
 * it's held, with applyGiveChanges() once the give goes ahead, so a refused give changes nothing.
 */
export async function postedGive(ctx: Ctx): Promise<PostedGive> {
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
  const qty = Math.max(1, ctx.postInt('quantity', 1));
  const notes = ctx.postStr('notes', 255);
  if (known) {
    const changes = postedValueChanges(ctx, known, { price: true });
    return { item: known, qty, notes, changes, note: valueChangeNote(known.name, changes) };
  }
  const text = ctx.postStr('price', 40);
  const price = parsePrice(text);
  if (text !== '' && price === null) ctx.htmxFail(PRICE_FORMAT);
  const { item } = await findOrCreateItem(ctx, name, categoryId, ctx.postFloat('weight'), price ?? 0);
  return { item, qty, notes, changes: {}, note: '' };
}

/** Make a give's changes (from postedGive()) the campaign's values for its item. Call inside the give's transaction. */
export async function applyGiveChanges(ctx: TxCtx, give: PostedGive): Promise<void> {
  if (Object.keys(give.changes).length) {
    await setCampaignValues(ctx, await campaignId(ctx), give.item, give.changes);
  }
}
