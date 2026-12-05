import { requireDm } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import { html } from '../lib/html.js';
import { likeContains } from '../lib/text.js';
import { campaignRuleset } from '../repo/campaigns.js';
import { categoryById, itemByName } from '../repo/items.js';
import { itemDetails, suggestOptions, type SuggestRow } from '../views/partials/items.js';

/** How many items browsing a category lists at a time, before "Show more…". */
export const SUGGEST_BROWSE_MAX = 300;

/** A query-string number as PHP's (int) cast reads it: leading digits, else 0. */
function getInt(ctx: Ctx, key: string, max: number): number {
  return parseInt(ctx.getStr(key, max), 10) || 0;
}

/**
 * Options for the item-name suggestion list on the give and stock forms (views/partials/items.ts). Typing searches the
 * whole catalog by name, a dozen at a time; browse=1 lists one category A–Z, in batches from offset.
 */
export async function dmCatalogSuggest(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const select = `SELECT i.name, i.weight, i.price_cp, i.category_id, cat.name AS category FROM items i
                    JOIN categories cat ON cat.id = i.category_id`;
  const ruleset = await campaignRuleset(ctx);
  if (ctx.getStr('browse', 1) === '1') {
    const category = await categoryById(ctx, getInt(ctx, 'category_id', 11));
    if (!category) {
      ctx.fragment(html``);
    }
    const offset = Math.max(0, getInt(ctx, 'offset', 9));
    const batch = SUGGEST_BROWSE_MAX;
    const found = await ctx.db.all<SuggestRow>(`${select} WHERE i.category_id = ? AND i.ruleset = ? ORDER BY i.name, i.id LIMIT ${batch + 1} OFFSET ${offset}`, [
      Number(category.id),
      ruleset,
    ]);
    const rows = found.slice(0, batch);
    const head = offset === 0 ? (rows.length ? `${category.name}, A–Z` : `No ${category.name} items in the catalog yet.`) : undefined;
    const more = found.length > batch ? { offset: offset + batch, category: category.name } : undefined;
    ctx.fragment(suggestOptions(rows, { head, more }));
  }
  const search = ctx.getStr('item', 150);
  const rows =
    search === '' ? [] : await ctx.db.all<SuggestRow>(`${select} WHERE i.name LIKE ? ESCAPE '!' AND i.ruleset = ? ORDER BY i.name LIMIT 12`, [likeContains(search), ruleset]);
  ctx.fragment(suggestOptions(rows));
}

/**
 * The catalog's details of the item named in ?item=…, for the give and stock forms: its description to read, and its
 * price, weight and category, which assets/app.js copies into the form's fields.
 */
export async function dmCatalogDetails(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const name = ctx.getStr('item', 150);
  // The id prefix of the form's item field, so the description box keeps its ids (and its label) when redrawn.
  const id = ctx.getStr('for', 40).replace(/[^a-z0-9-]/g, '') || 'item';
  ctx.fragment(itemDetails(id, name === '' ? null : await itemByName(ctx, name, await campaignRuleset(ctx)), name));
}
