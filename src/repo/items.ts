import type { Ctx } from '../http/context.js';
import { campaignRuleset } from './campaigns.js';
import type { Category, Item } from './types.js';

export const MAX_TAG_LENGTH = 30;

/** The category of services: bought at a store and paid for like items, logged in the history, never put in a pack. */
export const SERVICE_SLUG = 'service';

/** The category of arrows, bolts and the like, which the SRD sells by the bundle (see bundleOf in inventory.ts). */
export const AMMUNITION_SLUG = 'ammunition';

export async function categories(ctx: Ctx): Promise<Category[]> {
  const cached = ctx.memo.get('categories') as Category[] | undefined;
  if (cached) return cached;
  const cats = await ctx.db.all<Category>('SELECT id, name, slug FROM categories ORDER BY sort_order, name');
  ctx.memo.set('categories', cats);
  return cats;
}

export async function categoryById(ctx: Ctx, id: number): Promise<Category | null> {
  return (await categories(ctx)).find((c) => Number(c.id) === id) ?? null;
}

/** The item with this name in this system. Names only have to be unique within one. */
export function itemByName(ctx: Ctx, name: string, ruleset: string): Promise<Item | null> {
  return ctx.db.one<Item>('SELECT * FROM items WHERE LOWER(name) = LOWER(?) AND ruleset = ?', [name, ruleset]);
}

/** Add an item to the catalog in `ruleset`'s system. Throws a DbError if the name is taken there. */
export async function createItem(
  ctx: Ctx,
  ruleset: string,
  name: string,
  categoryId: number,
  weight: number,
  priceCp: number,
  description = '',
): Promise<Item> {
  if (!(await categoryById(ctx, categoryId))) {
    categoryId = Number((await categories(ctx))[0]!.id);
  }
  const { insertId } = await ctx.db.run(
    'INSERT INTO items (ruleset, name, category_id, weight, price_cp, description) VALUES (?, ?, ?, ?, ?, ?)',
    [ruleset, name, categoryId, Math.max(0, weight), Math.max(0, priceCp), description === '' ? null : description],
  );
  return (await ctx.db.one<Item>('SELECT * FROM items WHERE id = ?', [insertId]))!;
}

/** Replace an item's tags. Call inside a transaction. */
export async function setItemTags(ctx: Ctx, itemId: number, tags: readonly string[]): Promise<void> {
  await ctx.db.run('DELETE FROM item_tags WHERE item_id = ?', [itemId]);
  for (const tag of tags) {
    await ctx.db.run('INSERT INTO item_tags (item_id, tag) VALUES (?, ?)', [itemId, tag]);
  }
}

/** Give each row a `tags` list, looking up the item whose id is in `idKey`. */
export async function withItemTags<T extends object>(ctx: Ctx, rows: T[], idKey: keyof T = 'id' as keyof T): Promise<(T & { tags: string[] })[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r[idKey]));
  const found = await ctx.db.all<{ item_id: number; tag: string }>(
    `SELECT item_id, tag FROM item_tags WHERE item_id IN (${ids.map(() => '?').join(',')}) ORDER BY tag`,
    ids,
  );
  const byItem = new Map<number, string[]>();
  for (const f of found) {
    const list = byItem.get(Number(f.item_id)) ?? [];
    list.push(f.tag);
    byItem.set(Number(f.item_id), list);
  }
  return rows.map((row) => ({ ...row, tags: byItem.get(Number(row[idKey])) ?? [] }));
}

/** The rows (from withItemTags) carrying every one of `tags`. */
export function havingTags<T extends { tags: string[] }>(rows: T[], tags: readonly string[]): T[] {
  return rows.filter((r) => tags.every((t) => r.tags.includes(t)));
}

/** Find the current campaign's item by name, or create it in that campaign's system with the given details. */
export async function findOrCreateItem(ctx: Ctx, name: string, categoryId: number, weight: number, priceCp: number): Promise<Item> {
  const ruleset = await campaignRuleset(ctx);
  return (await itemByName(ctx, name, ruleset)) ?? (await createItem(ctx, ruleset, name, categoryId, weight, priceCp));
}

/** Every tag in use anywhere in the current campaign's system's catalog. */
export async function allTags(ctx: Ctx): Promise<string[]> {
  const rows = await ctx.db.all<{ tag: string }>(
    'SELECT DISTINCT t.tag FROM item_tags t JOIN items i ON i.id = t.item_id WHERE i.ruleset = ? ORDER BY t.tag',
    [await campaignRuleset(ctx)],
  );
  return rows.map((r) => r.tag);
}
