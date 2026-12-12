// The item catalog page's queries: the current campaign's system's items, filtered and paged.

import type { Param } from '../db/types.js';
import type { Ctx } from '../http/context.js';
import { likeContains } from '../lib/text.js';
import { campaignRuleset } from './campaigns.js';
import { OPEN_SALE_STATUSES } from './inventory.js';
import { withItemTags } from './items.js';
import type { Item } from './types.js';

/** Every row is a set of inputs, so this also keeps the page light enough to edit. */
export const CATALOG_PAGE_SIZE = 50;

/** A catalog row: the item, its category, its tags, and how many packs, stashes, shelves, carts and open offers hold it. */
export interface CatalogItem extends Item {
  category: string;
  category_slug: string;
  uses: number;
  tags: string[];
}

/** One page of the catalog, as the table and its pager draw it. */
export interface CatalogPage {
  items: CatalogItem[];
  page: number;
  pages: number;
  total: number;
  /** The position of the page's first item, counting from 1. */
  first: number;
}

/** What the catalog is filtered by: a name search, a category's slug, and tags every item must carry. */
export interface CatalogFilters {
  search: string;
  cat: string;
  tags: string[];
}

/** The FROM and WHERE for the current campaign's system's items matching the filters, and its parameters. */
async function catalogQuery(ctx: Ctx, f: CatalogFilters, id: number | null = null): Promise<[string, Param[]]> {
  let sql = ' FROM items i JOIN categories cat ON cat.id = i.category_id WHERE i.ruleset = ?';
  const params: Param[] = [await campaignRuleset(ctx)];
  if (f.search !== '') {
    sql += " AND i.name LIKE ? ESCAPE '!'";
    params.push(likeContains(f.search));
  }
  if (f.cat !== '') {
    sql += ' AND cat.slug = ?';
    params.push(f.cat);
  }
  if (id !== null) {
    sql += ' AND i.id = ?';
    params.push(id);
  }
  for (const tag of f.tags) {
    sql += ' AND EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.tag = ?)';
    params.push(tag);
  }
  return [sql, params];
}

/** The columns a catalog row shows, with `query` from catalogQuery() and any LIMIT in `suffix`. */
async function catalogSelect(ctx: Ctx, [sql, params]: [string, Param[]], suffix = ''): Promise<CatalogItem[]> {
  const rows = await ctx.db.all<Omit<CatalogItem, 'tags'>>(
    `SELECT i.*, cat.name AS category, cat.slug AS category_slug,
            (SELECT COUNT(*) FROM inventory inv WHERE inv.item_id = i.id)
          + (SELECT COUNT(*) FROM party_items pi WHERE pi.item_id = i.id)
          + (SELECT COUNT(*) FROM store_stock st WHERE st.item_id = i.id)
          + (SELECT COUNT(*) FROM cart_items ci WHERE ci.item_id = i.id)
          + (SELECT COUNT(*) FROM sales sa WHERE sa.item_id = i.id AND sa.status IN ${OPEN_SALE_STATUSES})
          + (SELECT COUNT(*) FROM loot_box lb WHERE lb.item_id = i.id)
          + (SELECT COUNT(*) FROM loot_items li WHERE li.item_id = i.id AND li.status = 'open') AS uses` +
      `${sql} ORDER BY cat.sort_order, i.name, i.id${suffix}`,
    params,
  );
  return withItemTags(ctx, rows as (Omit<CatalogItem, 'tags'> & Record<string, unknown>)[]);
}

/** Catalog items matching the filters; with `id`, only that item, if it matches. */
export async function catalogRows(ctx: Ctx, f: CatalogFilters, id: number | null = null): Promise<CatalogItem[]> {
  return catalogSelect(ctx, await catalogQuery(ctx, f, id));
}

/** An item of the current campaign's system. Another system's reads as not found, as a tab left open on another campaign might ask for one. */
export async function catalogItem(ctx: Ctx, id: number): Promise<CatalogItem | null> {
  return (await catalogRows(ctx, { search: '', cat: '', tags: [] }, id))[0] ?? null;
}

/** One page of the catalog. A page past the end shows the last one, since a delete or a filter can leave a page with nothing on it. */
export async function catalogPage(ctx: Ctx, f: CatalogFilters, page: number): Promise<CatalogPage> {
  const query = await catalogQuery(ctx, f);
  const total = Number(await ctx.db.val('SELECT COUNT(*)' + query[0], query[1]));
  const pages = Math.max(1, Math.ceil(total / CATALOG_PAGE_SIZE));
  const at = Math.max(1, Math.min(page, pages));
  const offset = (at - 1) * CATALOG_PAGE_SIZE;
  return {
    items: await catalogSelect(ctx, query, ` LIMIT ${CATALOG_PAGE_SIZE} OFFSET ${offset}`),
    page: at,
    pages,
    total,
    first: offset + 1,
  };
}

/** An item as the give and stock forms' suggestion list shows it. */
export interface SuggestRow {
  name: string;
  weight: number;
  price_cp: number;
  category_id: number;
  category: string;
}

const SUGGEST_SELECT = `SELECT i.name, i.weight, i.price_cp, i.category_id, cat.name AS category FROM items i
                          JOIN categories cat ON cat.id = i.category_id`;

/** Up to `limit` of one category's items A–Z, from `offset`, in the current campaign's system. */
export async function suggestByCategory(ctx: Ctx, categoryId: number, offset: number, limit: number): Promise<SuggestRow[]> {
  return ctx.db.all<SuggestRow>(`${SUGGEST_SELECT} WHERE i.category_id = ? AND i.ruleset = ? ORDER BY i.name, i.id LIMIT ${limit} OFFSET ${offset}`, [
    categoryId,
    await campaignRuleset(ctx),
  ]);
}

/** The first dozen items A–Z whose names contain `search`, in the current campaign's system. */
export async function suggestByName(ctx: Ctx, search: string): Promise<SuggestRow[]> {
  return ctx.db.all<SuggestRow>(`${SUGGEST_SELECT} WHERE i.name LIKE ? ESCAPE '!' AND i.ruleset = ? ORDER BY i.name LIMIT 12`, [
    likeContains(search),
    await campaignRuleset(ctx),
  ]);
}

/** Save a catalog item's fields. A blank description is stored as none. */
export async function saveItem(
  ctx: Ctx,
  id: number,
  item: { name: string; categoryId: number; weight: number; priceCp: number; description: string },
): Promise<void> {
  await ctx.db.run('UPDATE items SET name = ?, category_id = ?, weight = ?, price_cp = ?, description = ? WHERE id = ?', [
    item.name,
    item.categoryId,
    item.weight,
    item.priceCp,
    item.description === '' ? null : item.description,
    id,
  ]);
}

/**
 * Delete a catalog item, with the settled offers to sell and the loot lines already handed out that name it; the pack
 * history keeps what was sold or given. Call inside a transaction.
 */
export async function deleteItem(ctx: Ctx, id: number): Promise<void> {
  await ctx.db.run('DELETE FROM sales WHERE item_id = ?', [id]);
  await ctx.db.run("DELETE FROM loot_items WHERE item_id = ? AND status <> 'open'", [id]);
  await ctx.db.run('DELETE FROM items WHERE id = ?', [id]);
}
