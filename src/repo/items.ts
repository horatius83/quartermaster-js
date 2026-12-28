import type { Ctx, TxCtx } from '../http/context.js';
import { campaignId, campaignRuleset } from './campaigns.js';
import type { Category, Item } from './types.js';

// The catalog. A system's template items (owner_campaign_id 0: the SRD, and what DMs added before campaigns had their
// own) are shared by every campaign of that system; a campaign can give any of them its own price, weight, description
// and tags, in campaign_items and campaign_item_tags, which only it sees. The items a DM makes up belong to their
// campaign alone, and are changed in place.
//
// Queries that show an item's price, weight or description join the campaign's own values with campaignValues() and
// read them with ITEM_WEIGHT, ITEM_PRICE and ITEM_DESCRIPTION, so a campaign always sees its own. Its tags come from
// withItemTags() with the campaign, and a filter on one from HAS_TAG.

/** SQL joining a campaign's own values for item `i`, as `co`. `campaign` is SQL for the campaign's id: a column, or ?. */
export function campaignValues(campaign: string, i = 'i', co = 'co'): string {
  return `LEFT JOIN campaign_items ${co} ON ${co}.item_id = ${i}.id AND ${co}.campaign_id = ${campaign}`;
}

/** An item's weight as the campaign joined by campaignValues() sees it. */
export const ITEM_WEIGHT = 'COALESCE(co.weight, i.weight)';
/** An item's price as the campaign joined by campaignValues() sees it. */
export const ITEM_PRICE = 'COALESCE(co.price_cp, i.price_cp)';
/** An item's description as the campaign joined by campaignValues() sees it: a campaign's '' is none. */
export const ITEM_DESCRIPTION = "NULLIF(COALESCE(co.description, i.description), '')";

/**
 * SQL for whether item `i` has a tag (both ?, given the same tag) for the campaign joined by campaignValues(): the
 * campaign's own tags where it has them, else the template's.
 */
export const HAS_TAG = `(CASE WHEN co.own_tags = 1
    THEN EXISTS (SELECT 1 FROM campaign_item_tags ct WHERE ct.campaign_id = co.campaign_id AND ct.item_id = i.id AND ct.tag = ?)
    ELSE EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.tag = ?) END)`;

/** An item's columns, as Item has them, with the joined campaign's values. */
export const ITEM_COLUMNS = `i.id, i.ruleset, i.owner_campaign_id, i.name, i.category_id, ${ITEM_WEIGHT} AS weight,
  ${ITEM_PRICE} AS price_cp, ${ITEM_DESCRIPTION} AS description`;

/**
 * SQL for whether item `i` is in the catalog of the campaign whose id is the first ?, and of system ruleset (the
 * second): its own items, and the template's except where it has its own of that name. Names compare as srdNameKey()
 * does, so a DM's "Tinker's tools" hides the SRD's "Tinker’s tools". Takes both ids, as [id, id].
 */
export function visibleTo(i = 'i'): string {
  return `${i}.ruleset = ? AND (${i}.owner_campaign_id = ? OR (${i}.owner_campaign_id = 0 AND NOT EXISTS (
    SELECT 1 FROM items mine WHERE mine.ruleset = ${i}.ruleset AND mine.owner_campaign_id = ?
       AND ${nameKeySql('mine.name')} = ${nameKeySql(`${i}.name`)})))`;
}

/** SQL for srdNameKey() of a name column. */
function nameKeySql(column: string): string {
  return `REPLACE(LOWER(${column}), '’', '''')`;
}

/** The parameters visibleTo() takes. */
export function visibleParams(ruleset: string, campaign: number): [string, number, number] {
  return [ruleset, campaign, campaign];
}

export const MAX_TAG_LENGTH = 30;

/** The category of services: bought at a store and paid for like items, logged in the history, never put in a pack. */
export const SERVICE_SLUG = 'service';

/** The category of arrows, bolts and the like, which the SRD sells by the bundle (see bundleOf in inventory.ts). */
export const AMMUNITION_SLUG = 'ammunition';

export async function categories(ctx: Ctx): Promise<Category[]> {
  return ctx.remember('categories', () => ctx.db.all<Category>('SELECT id, name, slug FROM categories ORDER BY sort_order, name'));
}

export async function categoryById(ctx: Ctx, id: number): Promise<Category | null> {
  return (await categories(ctx)).find((c) => Number(c.id) === id) ?? null;
}

/**
 * The item with this name in this system, as a campaign (by default the current one) sees it: its own item of that
 * name, or else the template's, with the campaign's own values. Names only have to be unique within one campaign's
 * catalog.
 */
export async function itemByName(ctx: Ctx, name: string, ruleset: string, campaign?: number): Promise<Item | null> {
  const id = campaign ?? (await campaignId(ctx));
  return ctx.db.one<Item>(
    `SELECT ${ITEM_COLUMNS} FROM items i ${campaignValues('?')}
      WHERE LOWER(i.name) = LOWER(?) AND i.ruleset = ? AND i.owner_campaign_id IN (0, ?)
      ORDER BY i.owner_campaign_id DESC LIMIT 1`,
    [id, name, ruleset, id],
  );
}

/** An item by id, as a campaign (by default the current one) sees it. Any campaign's: check whose it is. */
export async function itemById(ctx: Ctx, itemId: number, campaign?: number): Promise<Item | null> {
  const id = campaign ?? (await campaignId(ctx));
  return ctx.db.one<Item>(`SELECT ${ITEM_COLUMNS} FROM items i ${campaignValues('?')} WHERE i.id = ?`, [id, itemId]);
}

/**
 * Add an item to the catalog in `ruleset`'s system: to campaign `owner`'s own, or with 0 to the template every
 * campaign of the system shares. Throws a DbError if the name is taken there.
 */
export async function createItem(
  ctx: Ctx,
  ruleset: string,
  name: string,
  categoryId: number,
  weight: number,
  priceCp: number,
  description = '',
  owner = 0,
): Promise<Item> {
  if (!(await categoryById(ctx, categoryId))) {
    categoryId = Number((await categories(ctx))[0]!.id);
  }
  const { insertId } = await ctx.db.run(
    'INSERT INTO items (ruleset, owner_campaign_id, name, category_id, weight, price_cp, description) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [ruleset, owner, name, categoryId, Math.max(0, weight), Math.max(0, priceCp), description === '' ? null : description],
  );
  return (await ctx.db.one<Item>(`SELECT ${ITEM_COLUMNS} FROM items i ${campaignValues('?')} WHERE i.id = ?`, [owner, insertId]))!;
}

/** What a campaign can change about an item: undefined leaves a value as it is. */
export interface ItemValues {
  weight?: number;
  priceCp?: number;
  /** '' for none. */
  description?: string;
}

/**
 * Change an item's price, weight or description for one campaign. Its own item changes in place; a template item gets
 * the campaign's own values, and a value that matches the template's goes back to following it.
 */
export async function setCampaignValues(ctx: TxCtx, campaign: number, item: Item, values: ItemValues): Promise<void> {
  const db = ctx.db;
  const weight = values.weight === undefined ? undefined : Math.max(0, Math.round(values.weight * 100) / 100);
  const price = values.priceCp === undefined ? undefined : Math.max(0, Math.round(values.priceCp));
  const description = values.description;
  if (Number(item.owner_campaign_id) !== 0) {
    if (Number(item.owner_campaign_id) !== campaign) throw new Error(`Item ${item.id} belongs to another campaign.`);
    const sets: string[] = [];
    const params: (number | string | null)[] = [];
    if (weight !== undefined) {
      sets.push('weight = ?');
      params.push(weight);
    }
    if (price !== undefined) {
      sets.push('price_cp = ?');
      params.push(price);
    }
    if (description !== undefined) {
      sets.push('description = ?');
      params.push(description === '' ? null : description);
    }
    if (sets.length) await db.run(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`, [...params, Number(item.id)]);
    return;
  }
  const base = (await db.one<{ weight: number; price_cp: number; description: string | null }>(
    'SELECT weight, price_cp, description FROM items WHERE id = ?',
    [Number(item.id)],
  ))!;
  const own = await db.one<{ weight: number | null; price_cp: number | null; description: string | null; own_tags: number }>(
    'SELECT weight, price_cp, description, own_tags FROM campaign_items WHERE campaign_id = ? AND item_id = ?',
    [campaign, Number(item.id)],
  );
  // Each value: the new one, or the campaign's own as it was. One the same as the template's is stored as NULL.
  const w = weight !== undefined ? weight : own?.weight ?? null;
  const p = price !== undefined ? price : own?.price_cp ?? null;
  const d = description !== undefined ? description : own?.description ?? null;
  const row = {
    weight: w === null || Math.round(Number(w) * 100) === Math.round(Number(base.weight) * 100) ? null : Number(w),
    price_cp: p === null || Number(p) === Number(base.price_cp) ? null : Number(p),
    description: d === null || d === (base.description ?? '') ? null : d,
  };
  if (row.weight === null && row.price_cp === null && row.description === null && !Number(own?.own_tags)) {
    await db.run('DELETE FROM campaign_items WHERE campaign_id = ? AND item_id = ?', [campaign, Number(item.id)]);
  } else if (own) {
    await db.run('UPDATE campaign_items SET weight = ?, price_cp = ?, description = ? WHERE campaign_id = ? AND item_id = ?', [
      row.weight,
      row.price_cp,
      row.description,
      campaign,
      Number(item.id),
    ]);
  } else {
    await db.run('INSERT INTO campaign_items (campaign_id, item_id, weight, price_cp, description) VALUES (?, ?, ?, ?, ?)', [
      campaign,
      Number(item.id),
      row.weight,
      row.price_cp,
      row.description,
    ]);
  }
}

/**
 * The item in campaign `to`'s catalog of system `ruleset` (by default the item's own) that stands for `item`: its own
 * or the template's of that name, else a copy of `item` as the campaign's own, with the values and tags it has where
 * it came from (campaign `from`). For things moving between campaigns, as a store copied to another. Call inside a
 * transaction.
 */
export async function carryItem(ctx: TxCtx, item: Item, from: number, to: number, ruleset = item.ruleset): Promise<Item> {
  if (Number(item.owner_campaign_id) === to && ruleset === item.ruleset) return item;
  const found = await itemByName(ctx, item.name, ruleset, to);
  if (found) return found;
  const copy = await createItem(ctx, ruleset, item.name, Number(item.category_id), Number(item.weight), Number(item.price_cp), item.description ?? '', to);
  const [tagged] = await withItemTags(ctx, [item], 'id', from);
  await setItemTags(ctx, Number(copy.id), tagged!.tags);
  return copy;
}

/** Put a template item back to the template's price, weight, description and tags for one campaign. */
export async function resetCampaignValues(ctx: TxCtx, campaign: number, itemId: number): Promise<void> {
  await ctx.db.run('DELETE FROM campaign_item_tags WHERE campaign_id = ? AND item_id = ?', [campaign, itemId]);
  await ctx.db.run('DELETE FROM campaign_items WHERE campaign_id = ? AND item_id = ?', [campaign, itemId]);
}

/**
 * Change an item's tags for one campaign. Its own item's change in place; a template item gets the campaign's own,
 * and tags the same as the template's go back to following it. Call inside a transaction.
 */
export async function setCampaignTags(ctx: TxCtx, campaign: number, item: Item, tags: readonly string[]): Promise<void> {
  const db = ctx.db;
  const id = Number(item.id);
  if (Number(item.owner_campaign_id) !== 0) {
    if (Number(item.owner_campaign_id) !== campaign) throw new Error(`Item ${id} belongs to another campaign.`);
    await setItemTags(ctx, id, tags);
    return;
  }
  const template = (await db.all<{ tag: string }>('SELECT tag FROM item_tags WHERE item_id = ?', [id])).map((r) => r.tag);
  const same = template.length === tags.length && tags.every((t) => template.includes(t));
  await db.run('DELETE FROM campaign_item_tags WHERE campaign_id = ? AND item_id = ?', [campaign, id]);
  const row = await db.one('SELECT 1 FROM campaign_items WHERE campaign_id = ? AND item_id = ?', [campaign, id]);
  if (same) {
    if (row) {
      await db.run('UPDATE campaign_items SET own_tags = 0 WHERE campaign_id = ? AND item_id = ?', [campaign, id]);
      await db.run(
        'DELETE FROM campaign_items WHERE campaign_id = ? AND item_id = ? AND weight IS NULL AND price_cp IS NULL AND description IS NULL',
        [campaign, id],
      );
    }
    return;
  }
  if (row) {
    await db.run('UPDATE campaign_items SET own_tags = 1 WHERE campaign_id = ? AND item_id = ?', [campaign, id]);
  } else {
    await db.run('INSERT INTO campaign_items (campaign_id, item_id, own_tags) VALUES (?, ?, 1)', [campaign, id]);
  }
  for (const tag of tags) {
    await db.run('INSERT INTO campaign_item_tags (campaign_id, item_id, tag) VALUES (?, ?, ?)', [campaign, id, tag]);
  }
}

/**
 * Delete a deleted campaign's own items that nothing holds any more, so they can't turn up in a campaign that gets its
 * id later. Call inside a transaction, once the campaign is gone.
 */
export async function deleteOwnItems(ctx: TxCtx, campaign: number): Promise<void> {
  await ctx.db.run(
    `DELETE FROM items WHERE owner_campaign_id = ?
        AND NOT EXISTS (SELECT 1 FROM inventory x WHERE x.item_id = items.id)
        AND NOT EXISTS (SELECT 1 FROM party_items x WHERE x.item_id = items.id)
        AND NOT EXISTS (SELECT 1 FROM loot_items x WHERE x.item_id = items.id)
        AND NOT EXISTS (SELECT 1 FROM loot_box x WHERE x.item_id = items.id)
        AND NOT EXISTS (SELECT 1 FROM store_stock x WHERE x.item_id = items.id)
        AND NOT EXISTS (SELECT 1 FROM cart_items x WHERE x.item_id = items.id)
        AND NOT EXISTS (SELECT 1 FROM sales x WHERE x.item_id = items.id)`,
    [campaign],
  );
}

/** Replace an item's tags. Call inside a transaction. */
export async function setItemTags(ctx: TxCtx, itemId: number, tags: readonly string[]): Promise<void> {
  await ctx.db.run('DELETE FROM item_tags WHERE item_id = ?', [itemId]);
  for (const tag of tags) {
    await ctx.db.run('INSERT INTO item_tags (item_id, tag) VALUES (?, ?)', [itemId, tag]);
  }
}

/**
 * Give each row a `tags` list, looking up the item whose id is in `idKey`: as campaign `campaign` sees them (its own
 * tags for a template item, where it has them), or with null the template's.
 */
export async function withItemTags<T extends object>(
  ctx: Ctx,
  rows: T[],
  idKey: keyof T = 'id' as keyof T,
  campaign: number | null = null,
): Promise<(T & { tags: string[] })[]> {
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.map((r) => Number(r[idKey])))];
  const marks = ids.map(() => '?').join(',');
  const found = await ctx.db.all<{ item_id: number; tag: string }>(`SELECT item_id, tag FROM item_tags WHERE item_id IN (${marks}) ORDER BY tag`, ids);
  const byItem = new Map<number, string[]>();
  for (const f of found) {
    const list = byItem.get(Number(f.item_id)) ?? [];
    list.push(f.tag);
    byItem.set(Number(f.item_id), list);
  }
  if (campaign !== null) {
    const own = await ctx.db.all<{ item_id: number }>(
      `SELECT item_id FROM campaign_items WHERE campaign_id = ? AND own_tags = 1 AND item_id IN (${marks})`,
      [campaign, ...ids],
    );
    for (const { item_id } of own) byItem.set(Number(item_id), []);
    if (own.length) {
      const ownIds = own.map((r) => Number(r.item_id));
      const tags = await ctx.db.all<{ item_id: number; tag: string }>(
        `SELECT item_id, tag FROM campaign_item_tags WHERE campaign_id = ? AND item_id IN (${ownIds.map(() => '?').join(',')}) ORDER BY tag`,
        [campaign, ...ownIds],
      );
      for (const f of tags) byItem.get(Number(f.item_id))!.push(f.tag);
    }
  }
  return rows.map((row) => ({ ...row, tags: byItem.get(Number(row[idKey])) ?? [] }));
}

/** The rows (from withItemTags) carrying every one of `tags`. */
export function havingTags<T extends { tags: string[] }>(rows: T[], tags: readonly string[]): T[] {
  return rows.filter((r) => tags.every((t) => r.tags.includes(t)));
}

/**
 * Find the current campaign's item by name, or add it to that campaign's own catalog with the given details. `created`
 * says which.
 */
export async function findOrCreateItem(
  ctx: Ctx,
  name: string,
  categoryId: number,
  weight: number,
  priceCp: number,
): Promise<{ item: Item; created: boolean }> {
  const ruleset = await campaignRuleset(ctx);
  const known = await itemByName(ctx, name, ruleset);
  if (known) return { item: known, created: false };
  return { item: await createItem(ctx, ruleset, name, categoryId, weight, priceCp, '', await campaignId(ctx)), created: true };
}

/** Every tag in use in the current campaign's catalog. */
export async function allTags(ctx: Ctx): Promise<string[]> {
  const campaign = await campaignId(ctx);
  const params = visibleParams(await campaignRuleset(ctx), campaign);
  const rows = await ctx.db.all<{ tag: string }>(
    `SELECT t.tag FROM item_tags t JOIN items i ON i.id = t.item_id ${campaignValues('?')}
      WHERE ${visibleTo()} AND COALESCE(co.own_tags, 0) = 0
     UNION
     SELECT ct.tag FROM campaign_item_tags ct JOIN items i ON i.id = ct.item_id ${campaignValues('?')}
      WHERE ct.campaign_id = ? AND co.own_tags = 1 AND ${visibleTo()}
     ORDER BY tag`,
    [campaign, ...params, campaign, campaign, ...params],
  );
  return rows.map((r) => r.tag);
}
