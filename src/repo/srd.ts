// Loading a system's SRD items (its gear, or its magic items) into its catalog, from the JSON in data/.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.js';
import { DbError } from '../db/types.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { parsePrice } from '../lib/money.js';
import { parseTags } from '../lib/text.js';
import { categories, createItem, itemByName, setItemTags, withItemTags } from './items.js';
import { srdNameKey } from './spells.js';

export { SRD_RULESETS } from './spells.js';

/**
 * The sets of SRD items each system loads separately, each from data/srd-<system><file>.json: what its dashboard
 * section is titled, how its button's name ends ("Load 5e SRD gear"), and what one of its items is called.
 */
export const SRD_SETS = {
  gear: { file: '', title: 'Weapons, armor and gear', button: 'gear', noun: 'gear item' },
  magic: { file: '-magic', title: 'Magic items', button: 'magic items', noun: 'magic item' },
} as const;

export type SrdSet = keyof typeof SRD_SETS;

export function isSrdSet(set: string): set is SrdSet {
  return Object.hasOwn(SRD_SETS, set);
}

/** A bundled SRD item, as data/srd-<system>[-magic].json lists it. */
export interface SrdItem {
  name: string;
  /** The category's slug. */
  category: string;
  /** In lb. */
  weight: number;
  /** As a DM would type it: "15 gp". */
  price: string;
  tags: string[];
  description: string;
}

/** What an earlier version of the data gave an item it had in another set. */
interface MovedItem {
  category: string;
  tags: string[];
  description: string;
}

const files = new Map<string, unknown>();

function readData<T>(name: string): T | null {
  if (!files.has(name)) {
    const file = path.join(ROOT_DIR, 'data', `${name}.json`);
    files.set(name, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
  }
  return files.get(name) as T | null;
}

/** One set of the bundled SRD items for a system in SRD_RULESETS. */
export function srdItems(ruleset: string, set: SrdSet = 'gear'): SrdItem[] {
  const data = readData<{ items: SrdItem[] }>(`srd-${ruleset}${SRD_SETS[set].file}`);
  if (!data) {
    throw new Error(`There are no ${set} SRD items for ${ruleset}.`);
  }
  return data.items;
}

/**
 * Sentences that earlier versions of a set's SRD data had, each pointing to a table the catalog doesn't include. Loading
 * the set takes them out of descriptions already in the catalog, so a catalog loaded before they were cut loses them too.
 */
const SRD_STALE_TEXT: Record<string, Partial<Record<SrdSet, string[]>>> = {
  '5e': {
    gear: [
      ' The table shows examples of the most common types of tools, each providing items related to a single craft.',
      'Several of the most common types of musical instruments are shown on the table as examples. ',
      ' A few common examples appear on the Tools table, but other kinds of gaming sets exist.',
    ],
  },
};

/**
 * A system's descriptions with a set's stale sentences taken out, as SQL and its parameters: REPLACE is exact in both
 * databases, so comparing its result with the description finds the rows it would change, whatever the collation.
 */
function tidiedDescription(ruleset: string, set: SrdSet): [string, string[]] | null {
  const stale = SRD_STALE_TEXT[ruleset]?.[set] ?? [];
  if (!stale.length) {
    return null;
  }
  let sql = 'description';
  for (let i = 0; i < stale.length; i++) {
    sql = `REPLACE(${sql}, ?, '')`;
  }
  return [sql, stale];
}

/** How many of a system's descriptions still have one of a set's stale sentences. */
export async function srdStaleCount(ctx: Ctx, ruleset: string, set: SrdSet): Promise<number> {
  const tidied = tidiedDescription(ruleset, set);
  if (!tidied) {
    return 0;
  }
  const [sql, params] = tidied;
  // The catalog's own descriptions, and those campaigns changed (often by adding to the catalog's, sentence and all).
  const own = Number(await ctx.db.val(`SELECT COUNT(*) FROM items WHERE ruleset = ? AND description <> ${sql}`, [ruleset, ...params]));
  const changed = Number(
    await ctx.db.val(
      `SELECT COUNT(*) FROM campaign_items JOIN items i ON i.id = campaign_items.item_id
        WHERE i.ruleset = ? AND campaign_items.description <> ${sql.replaceAll('description', 'campaign_items.description')}`,
      [ruleset, ...params],
    ),
  );
  return own + changed;
}

/** The items an earlier version of a system's data had in another set and that are in `set` now, by name key. */
function movedItems(ruleset: string, set: SrdSet): Map<string, MovedItem> {
  const data = readData<{ sets: Partial<Record<SrdSet, Record<string, MovedItem>>> }>(`srd-${ruleset}-moved`);
  return new Map(Object.entries(data?.sets[set] ?? {}).map(([name, row]) => [srdNameKey(name), row]));
}

/** A catalog item an earlier version of the data loaded with another set, and the category its row gives it now. */
export interface MisfiledItem {
  id: number;
  name: string;
  weight: number;
  description: string | null;
  slug: string;
  tags: string[];
  to_slug: string;
}

/**
 * A system's catalog items that an earlier version of a set's data loaded into another set and that are still there,
 * with their tags, the category they're in (slug) and the one the set's row gives them now (to_slug). An item is only
 * taken for the old row's if it's still in that row's category and still has every tag that row gave it (the SRD
 * table tags, minor/medium/major, mark it): one the DM put in another category, or made themselves under the same name,
 * is theirs and is left alone. A moved row the set no longer has is ignored.
 */
export async function srdMisfiledItems(ctx: Ctx, ruleset: string, set: SrdSet): Promise<MisfiledItem[]> {
  const moved = movedItems(ruleset, set);
  if (!moved.size) {
    return [];
  }
  const now = new Map(srdItems(ruleset, set).map((row) => [srdNameKey(row.name), row.category]));
  const slugs = [...new Set([...moved.values()].map((m) => m.category))];
  const items = await ctx.db.all<Omit<MisfiledItem, 'tags' | 'to_slug'>>(
    `SELECT i.id, i.name, i.weight, i.description, c.slug FROM items i JOIN categories c ON c.id = i.category_id
      WHERE i.ruleset = ? AND i.owner_campaign_id = 0 AND c.slug IN (${slugs.map(() => '?').join(',')})`,
    [ruleset, ...slugs],
  );
  const candidates = items.filter((item) => {
    const key = srdNameKey(item.name);
    return now.has(key) && moved.get(key)?.category === item.slug;
  });
  const misfiled: MisfiledItem[] = [];
  for (const item of await withItemTags(ctx, candidates)) {
    const key = srdNameKey(item.name);
    if (moved.get(key)!.tags.every((tag) => item.tags.includes(tag))) {
      misfiled.push({ ...item, to_slug: now.get(key)! });
    }
  }
  return misfiled;
}

/** Where misfiled items are and where they go, by category name in the catalog's order: "from Magic Item to Weapon and Armor". */
export async function srdRefilePhrase(ctx: Ctx, items: readonly Pick<MisfiledItem, 'slug' | 'to_slug'>[]): Promise<string> {
  const cats = await categories(ctx);
  const list = (slugs: string[]) => {
    const names = cats.filter((c) => slugs.includes(c.slug)).map((c) => c.name);
    const last = names.pop() ?? '';
    return names.length ? `${names.join(', ')} and ${last}` : last;
  };
  return `from ${list(items.map((i) => i.slug))} to ${list(items.map((i) => i.to_slug))}`;
}

/**
 * Move a set's misfiled items to the category its rows give them now, and return them. Each takes the row's weight if
 * it has none (the old rows had none), swaps the tags the old row gave it for the new row's (keeping the DM's own), and
 * takes the new description if it still has the old one. Its price and name stay.
 */
async function refileSrdItems(ctx: TxCtx, ruleset: string, set: SrdSet, rows: SrdItem[], categoryIds: Map<string, number>): Promise<MisfiledItem[]> {
  const moved = movedItems(ruleset, set);
  const byKey = new Map(rows.map((row) => [srdNameKey(row.name), row]));
  const refiled = await srdMisfiledItems(ctx, ruleset, set);
  for (const item of refiled) {
    const key = srdNameKey(item.name);
    const { weight, tags, description } = byKey.get(key)!;
    const { tags: oldTags, description: oldDescription } = moved.get(key)!;
    await ctx.db.run('UPDATE items SET category_id = ?, weight = ?, description = ? WHERE id = ?', [
      categoryIds.get(item.to_slug)!,
      Number(item.weight) > 0 ? Number(item.weight) : weight,
      (item.description ?? '') === oldDescription ? description : item.description,
      item.id,
    ]);
    await setItemTags(ctx, Number(item.id), parseTags([...item.tags.filter((t) => !oldTags.includes(t)), ...tags].join(',')));
  }
  return refiled;
}

/**
 * The name keys a system's template already has, to compare SRD rows against. A campaign's own item of the same name
 * doesn't count: the SRD item goes in the template, and that campaign keeps seeing its own.
 */
export async function srdTakenKeys(ctx: Ctx, ruleset: string): Promise<Set<string>> {
  const rows = await ctx.db.all<{ name: string }>('SELECT name FROM items WHERE ruleset = ? AND owner_campaign_id = 0', [ruleset]);
  return new Set(rows.map((r) => srdNameKey(r.name)));
}

/**
 * How much of one set of a system's SRD is in its catalog: how many rows are bundled (total) and how many of those it
 * has (present). Pass the system's srdTakenKeys() when checking several sets, so the catalog is read once.
 */
export async function srdStatus(ctx: Ctx, ruleset: string, set: SrdSet = 'gear', taken?: Set<string>): Promise<{ total: number; present: number }> {
  const keys = taken ?? (await srdTakenKeys(ctx, ruleset));
  const rows = srdItems(ruleset, set);
  return { total: rows.length, present: rows.filter((row) => keys.has(srdNameKey(row.name))).length };
}

export interface SrdImport {
  added: number;
  skipped: number;
  /** How many descriptions lost a stale sentence. */
  tidied: number;
  /** How many items loaded with another set were re-filed into this one, and srdRefilePhrase() for them. */
  moved: number;
  movedWhere: string;
}

/**
 * Add one set of a system's SRD items to its catalog. A name that system already has is skipped, so a DM's own prices
 * and descriptions are never overwritten; only the sentences in SRD_STALE_TEXT are taken out of them, and the items an
 * earlier version of the data put in the wrong set are moved.
 */
export async function importSrd(ctx: Ctx, ruleset: string, set: SrdSet = 'gear'): Promise<SrdImport> {
  const categoryIds = new Map((await categories(ctx)).map((c) => [c.slug, Number(c.id)]));
  const rows = srdItems(ruleset, set);
  // The database decides what counts as the same name, so its collation is what's asked when an insert fails.
  const seen = await srdTakenKeys(ctx, ruleset);
  return ctx.transaction(async (ctx) => {
    let added = 0;
    for (const { name, category: slug, weight, price, tags, description } of rows) {
      if (seen.has(srdNameKey(name))) {
        continue;
      }
      let id: number;
      try {
        id = Number((await createItem(ctx, ruleset, name, categoryIds.get(slug)!, weight, parsePrice(price) ?? 0, description)).id);
      } catch (e) {
        // The database's own rules call it taken after all (an accented spelling, or someone adding it just now).
        if (!(e instanceof DbError) || !(await itemByName(ctx, name, ruleset, 0))) {
          throw e;
        }
        continue;
      }
      await setItemTags(ctx, id, tags);
      added++;
    }
    let tidied = 0;
    const replace = tidiedDescription(ruleset, set);
    if (replace) {
      const [sql, params] = replace;
      tidied = (await ctx.db.run(`UPDATE items SET description = ${sql} WHERE ruleset = ? AND description <> ${sql}`, [...params, ruleset, ...params])).changes;
      // Campaigns' own descriptions of the system's items too.
      tidied += (
        await ctx.db.run(
          `UPDATE campaign_items SET description = ${sql}
            WHERE description <> ${sql} AND item_id IN (SELECT id FROM items WHERE ruleset = ?)`,
          [...params, ...params, ruleset],
        )
      ).changes;
    }
    const refiled = await refileSrdItems(ctx, ruleset, set, rows, categoryIds);
    return {
      added,
      skipped: rows.length - added,
      tidied,
      moved: refiled.length,
      movedWhere: refiled.length ? await srdRefilePhrase(ctx, refiled) : '',
    };
  });
}
