// The item catalog page's queries: the current campaign's system's items, filtered and paged.

import type { Param } from '../db/types.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { likeContains } from '../lib/text.js';
import { campaignId, campaignRuleset } from './campaigns.js';
import { OPEN_SALE_STATUSES } from './inventory.js';
import { campaignValues, HAS_TAG, ITEM_DESCRIPTION, ITEM_PRICE, ITEM_WEIGHT, visibleParams, visibleTo, withItemTags } from './items.js';
import { srdNameKey } from './spells.js';
import type { Item } from './types.js';

/** Every row is a set of inputs, so this also keeps the page light enough to edit. */
export const CATALOG_PAGE_SIZE = 50;

/**
 * A catalog row: the item with the campaign's values, its category, its tags, and how many of the campaign's packs,
 * stashes, shelves, carts and open offers hold it. A template item also has the template's values, and whether the
 * campaign has its own (customized).
 */
export interface CatalogItem extends Item {
  category: string;
  category_slug: string;
  uses: number;
  tags: string[];
  base_weight: number;
  base_price_cp: number;
  base_description: string | null;
  /** The template's tags. */
  base_tags: string[];
  customized: number;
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

/** The FROM and WHERE for the current campaign's catalog items matching the filters, and its parameters. */
async function catalogQuery(ctx: Ctx, f: CatalogFilters, id: number | null = null): Promise<[string, Param[]]> {
  const campaign = await campaignId(ctx);
  let sql = ` FROM items i ${campaignValues('?')} JOIN categories cat ON cat.id = i.category_id WHERE ${visibleTo()}`;
  const params: Param[] = [campaign, ...visibleParams(await campaignRuleset(ctx), campaign)];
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
    sql += ` AND ${HAS_TAG}`;
    params.push(tag, tag);
  }
  return [sql, params];
}

/** The columns a catalog row shows, with `query` from catalogQuery() and any LIMIT in `suffix`. */
async function catalogSelect(ctx: Ctx, [sql, params]: [string, Param[]], suffix = ''): Promise<CatalogItem[]> {
  const campaign = await campaignId(ctx);
  const rows = await ctx.db.all<Omit<CatalogItem, 'tags' | 'base_tags'>>(
    `SELECT i.id, i.ruleset, i.owner_campaign_id, i.name, i.category_id, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp,
            ${ITEM_DESCRIPTION} AS description, i.weight AS base_weight, i.price_cp AS base_price_cp,
            i.description AS base_description, CASE WHEN co.item_id IS NULL THEN 0 ELSE 1 END AS customized,
            cat.name AS category, cat.slug AS category_slug,
            (SELECT COUNT(*) FROM inventory inv WHERE inv.item_id = i.id
                AND inv.character_id IN (SELECT ch.id FROM characters ch WHERE ch.campaign_id = ?))
          + (SELECT COUNT(*) FROM party_items pi WHERE pi.item_id = i.id AND pi.campaign_id = ?)
          + (SELECT COUNT(*) FROM store_stock st WHERE st.item_id = i.id
                AND st.store_id IN (SELECT s.id FROM stores s WHERE s.campaign_id = ?))
          + (SELECT COUNT(*) FROM cart_items ci WHERE ci.item_id = i.id
                AND ci.cart_id IN (SELECT c.id FROM carts c JOIN stores s ON s.id = c.store_id WHERE s.campaign_id = ?))
          + (SELECT COUNT(*) FROM sales sa WHERE sa.item_id = i.id AND sa.status IN ${OPEN_SALE_STATUSES}
                AND sa.character_id IN (SELECT ch.id FROM characters ch WHERE ch.campaign_id = ?))
          + (SELECT COUNT(*) FROM loot_box lb WHERE lb.item_id = i.id AND lb.campaign_id = ?)
          + (SELECT COUNT(*) FROM loot_items li WHERE li.item_id = i.id AND li.status = 'open'
                AND li.loot_id IN (SELECT l.id FROM loot l WHERE l.campaign_id = ?)) AS uses` +
      `${sql} ORDER BY cat.sort_order, i.name, i.id${suffix}`,
    [campaign, campaign, campaign, campaign, campaign, campaign, campaign, ...params],
  );
  const tagged = await withItemTags(ctx, rows as (Omit<CatalogItem, 'tags' | 'base_tags'> & Record<string, unknown>)[], 'id', campaign);
  const template = new Map((await withItemTags(ctx, rows as { id: number }[])).map((r) => [Number(r.id), r.tags]));
  return tagged.map((r) => ({ ...r, base_tags: template.get(Number(r.id)) ?? [] }));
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

const SUGGEST_SELECT = `SELECT i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp, i.category_id, cat.name AS category
                          FROM items i ${campaignValues('?')} JOIN categories cat ON cat.id = i.category_id`;

/** SUGGEST_SELECT's and visibleTo()'s parameters, for the current campaign. */
async function suggestParams(ctx: Ctx): Promise<Param[]> {
  const campaign = await campaignId(ctx);
  return [campaign, ...visibleParams(await campaignRuleset(ctx), campaign)];
}

/** Up to `limit` of one category's items A–Z, from `offset`, in the current campaign's catalog. */
export async function suggestByCategory(ctx: Ctx, categoryId: number, offset: number, limit: number): Promise<SuggestRow[]> {
  return ctx.db.all<SuggestRow>(
    `${SUGGEST_SELECT} WHERE ${visibleTo()} AND i.category_id = ? ORDER BY i.name, i.id LIMIT ${limit} OFFSET ${offset}`,
    [...(await suggestParams(ctx)), categoryId],
  );
}

/** The first dozen items A–Z whose names contain `search`, in the current campaign's catalog. */
export async function suggestByName(ctx: Ctx, search: string): Promise<SuggestRow[]> {
  return ctx.db.all<SuggestRow>(`${SUGGEST_SELECT} WHERE ${visibleTo()} AND i.name LIKE ? ESCAPE '!' ORDER BY i.name LIMIT 12`, [
    ...(await suggestParams(ctx)),
    likeContains(search),
  ]);
}

/** Every item in the current campaign's catalog, as the suggestion list shows it. Looked up once per request. */
export function allSuggestions(ctx: Ctx): Promise<SuggestRow[]> {
  return ctx.remember('catalog-suggestions', async () =>
    ctx.db.all<SuggestRow>(`${SUGGEST_SELECT} WHERE ${visibleTo()} ORDER BY i.name`, await suggestParams(ctx)),
  );
}

/** What two names share when the catalog counts them as the same (see visibleTo): any case, and either apostrophe. */
export const catalogNameKey = srdNameKey;

/** Every item in the current campaign's catalog, by catalogNameKey(). Looked up once per request. */
export function catalogByName(ctx: Ctx): Promise<Map<string, SuggestRow>> {
  return ctx.remember('catalog-by-name', async () => new Map((await allSuggestions(ctx)).map((row) => [catalogNameKey(row.name), row])));
}

/** Rename a campaign's own item, or put it in another category. Template items keep theirs. */
export async function renameOwnItem(ctx: Ctx, id: number, name: string, categoryId: number): Promise<void> {
  await ctx.db.run('UPDATE items SET name = ?, category_id = ? WHERE id = ? AND owner_campaign_id = ?', [name, categoryId, id, await campaignId(ctx)]);
}

/**
 * Delete a catalog item, with the settled offers to sell and the loot lines already handed out that name it; the pack
 * history keeps what was sold or given. Call inside a transaction.
 */
export async function deleteItem(ctx: TxCtx, id: number): Promise<void> {
  await ctx.db.run('DELETE FROM sales WHERE item_id = ?', [id]);
  await ctx.db.run("DELETE FROM loot_items WHERE item_id = ? AND status <> 'open'", [id]);
  await ctx.db.run('DELETE FROM items WHERE id = ?', [id]);
}
