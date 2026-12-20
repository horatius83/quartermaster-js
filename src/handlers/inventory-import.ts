// Putting many items in a character's pack at once, from a CSV file. The file is read into a review page, where each
// line is matched to the catalog by name: a line whose item isn't there can be pointed at a catalog item that is (a
// close match, or a search), or added to the catalog as it is. Nothing goes in the pack until the DM confirms.

import type { Ctx } from '../http/context.js';
import { campaignRuleset } from '../repo/campaigns.js';
import { catalogByName, catalogNameKey } from '../repo/catalog.js';
import { characterById } from '../repo/characters.js';
import { defaultCategory, parseImportPrice, parseWeight } from '../repo/csv-import.js';
import { addToInventory, asLanded, lockPack } from '../repo/inventory.js';
import { categories, categoryById, findOrCreateItem, itemByName, SERVICE_SLUG } from '../repo/items.js';
import { logInventory } from '../repo/log.js';
import { closeMatches, MAX_IMPORT_QTY, readPackCsv, textProblems } from '../repo/pack-csv.js';
import type { Category, Character, Item } from '../repo/types.js';
import { importReviewView, type ImportRow } from '../views/dm/inventory-import.js';
import { importDone, newImportId, postedImportId, postedImportRows, refuseRepeat, reviewAddress, TOO_MUCH_TEXT, tooMuchText } from './import-rows.js';

async function characterOr404(ctx: Ctx, id: number): Promise<Character> {
  return (await characterById(ctx, id)) ?? (await ctx.abort(404, 'No such character.'));
}

/** The categories a new item may go in: any but services, which never go in a pack. */
async function packCategories(ctx: Ctx): Promise<Category[]> {
  return (await categories(ctx)).filter((c) => c.slug !== SERVICE_SLUG);
}

/** The catalog's item of this name, typed in any case and with either kind of apostrophe. */
async function itemNamed(ctx: Ctx, name: string): Promise<Item | null> {
  const ruleset = await campaignRuleset(ctx);
  const exact = await itemByName(ctx, name, ruleset);
  if (exact) return exact;
  const row = (await catalogByName(ctx)).get(catalogNameKey(name));
  return row ? itemByName(ctx, row.name, ruleset) : null;
}

async function showRows(ctx: Ctx, char: Character, id: string, rows: ImportRow[], cats: Category[], ignored: string[] | null = null): Promise<never> {
  reviewAddress(ctx, `/dm/inventory/${Number(char.id)}`, ignored === null);
  return ctx.page(importReviewView(ctx, { char, id, rows, ignored: ignored ?? [], categories: cats }), `Import into ${char.name}’s pack`, 'inventory');
}

/** Look a row's item up in the catalog, with close matches to offer when it isn't there. */
async function matched(ctx: Ctx, row: Omit<ImportRow, 'found' | 'matches'>): Promise<ImportRow> {
  const found = row.item === '' ? null : await itemNamed(ctx, row.item);
  return { ...row, found, matches: found || row.item === '' ? [] : await closeMatches(ctx, row.item) };
}

/** Read a CSV file (pasted, or read into the form by assets/app.js) and show its lines to check. */
export async function dmInventoryImport(ctx: Ctx, characterId: number): Promise<void> {
  const char = await characterOr404(ctx, characterId);
  const back = `/dm/inventory/${characterId}`;
  const csv = ctx.postedString('csv');
  const { lines, ignored, error } = readPackCsv(csv, await categories(ctx));
  // The review page has each name twice: as the file has it, and as it's changed.
  const problem = error ?? (tooMuchText([csv, ...lines.map((l) => l.name)]) ? TOO_MUCH_TEXT : null);
  if (problem) {
    ctx.flash(problem, 'error');
    ctx.redirect(back);
  }
  const cats = await packCategories(ctx);
  const rows: ImportRow[] = [];
  for (const [i, l] of lines.entries()) {
    rows.push(
      await matched(ctx, {
        key: i,
        line: l.line,
        csvName: l.name,
        item: l.name,
        quantity: l.quantity,
        notes: l.notes,
        categoryId: l.categoryId !== null && cats.some((c) => Number(c.id) === l.categoryId) ? l.categoryId : defaultCategory(cats),
        weight: l.weight,
        value: l.value,
        include: true,
        wasFound: false,
        problems: l.problems,
      }),
    );
  }
  // Whether each was found when the page was drawn, so a name changed to one the catalog doesn't have is shown again.
  for (const r of rows) r.wasFound = r.found !== null;
  await showRows(ctx, char, newImportId(), rows, cats, ignored);
}

/** The rows as posted from the review page, in their order there. */
function postedRows(ctx: Ctx, cats: Category[]): Omit<ImportRow, 'found' | 'matches'>[] {
  return postedImportRows(ctx).map(({ key, str }) => {
    const categoryId = Number(str('category_id'));
    return {
      key,
      line: Number(str('line')) || 0,
      csvName: str('csv_name'),
      item: str('item').replace(/\s+/g, ' '),
      quantity: str('quantity'),
      notes: str('notes'),
      categoryId: cats.some((c) => Number(c.id) === categoryId) ? categoryId : defaultCategory(cats),
      weight: str('weight'),
      value: str('price'),
      include: str('include') === '1',
      wasFound: str('was_found') === '1',
      problems: [],
    };
  });
}

/** What stops a row going in the pack as it stands, if anything. */
async function rowProblems(ctx: Ctx, r: ImportRow): Promise<string[]> {
  if (r.item === '') return ['Type the name of the item, or untick it to leave it out.'];
  const problems = textProblems(r.item, r.notes);
  if (!/^\d+$/.test(r.quantity) || Number(r.quantity) < 1 || Number(r.quantity) > MAX_IMPORT_QTY) {
    problems.push(`Make the quantity a whole number from 1 to ${MAX_IMPORT_QTY.toLocaleString('en')}.`);
  }
  if (r.found) {
    if ((await categoryById(ctx, Number(r.found.category_id)))?.slug === SERVICE_SLUG) {
      problems.push(`${r.found.name} is a service, which can’t be put in a pack. Pick another item, or untick it.`);
    }
    return problems;
  }
  if (r.wasFound) {
    problems.push('That name isn’t in the catalog, so it will be added to it. Check its category, weight and value.');
  }
  if (r.weight !== '' && parseWeight(r.weight) === null) {
    problems.push('Make the weight a number of pounds, or leave it blank.');
  }
  if (r.value !== '' && parseImportPrice(r.value) === null) {
    problems.push('Write the value like “15 gp”, “5 sp” or “1 gp 5 sp”, or leave it blank.');
  }
  return problems;
}

/**
 * The review page's answer: Check again draws it again with each name looked up anew; Add puts every ticked line in
 * the pack, adding to the catalog the items it doesn't have, unless a line has a problem, when it's drawn again to fix.
 */
export async function dmInventoryImportConfirm(ctx: Ctx, characterId: number): Promise<void> {
  const char = await characterOr404(ctx, characterId);
  const back = `/dm/inventory/${characterId}`;
  const id = postedImportId(ctx);
  refuseRepeat(ctx, id, back);
  const cats = await packCategories(ctx);
  const rows: ImportRow[] = [];
  for (const r of postedRows(ctx, cats)) rows.push(await matched(ctx, r));
  const included = rows.filter((r) => r.include);

  const checkOnly = ctx.postStr('action', 10) === 'check';
  let blocked = false;
  for (const r of included) {
    r.problems = await rowProblems(ctx, r);
    blocked ||= r.problems.length > 0;
  }
  if (checkOnly || blocked || included.length === 0) {
    if (!checkOnly) {
      ctx.flash(included.length === 0 ? 'Tick at least one item to add.' : 'Some items need another look before they can go in the pack.', 'error');
    }
    // Every row now stands as the catalog has it, so a name changed back to a catalog item isn't flagged again.
    for (const r of rows) r.wasFound = r.found !== null;
    await showRows(ctx, char, id, rows, cats);
  }

  const { added, created } = await ctx.db.transaction(async () => {
    await lockPack(ctx, Number(char.campaign_id), characterId);
    let added = 0;
    let created = 0;
    const madeHere = new Map<string, Item>();
    for (const r of included) {
      // An earlier line of the file can have added it to the catalog.
      let item = r.found ?? madeHere.get(catalogNameKey(r.item));
      if (!item) {
        const made = await findOrCreateItem(ctx, r.item, r.categoryId, parseWeight(r.weight) ?? 0, parseImportPrice(r.value) ?? 0);
        if (made.created) created++;
        item = made.item;
        madeHere.set(catalogNameKey(r.item), item);
      }
      const landed = await addToInventory(ctx, characterId, Number(item.id), Number(r.quantity), r.notes);
      await logInventory(ctx, characterId, 'give', { item: landed, qty: landed.qty, notes: r.notes, detail: asLanded('From a CSV file', landed) });
      added += landed.qty;
    }
    return { added, created };
  });
  importDone(ctx, id);

  const lines = included.length === 1 ? '1 line' : `${included.length} lines`;
  ctx.flash(
    `Added ${added} ${added === 1 ? 'item' : 'items'} (${lines}) to ${char.name}’s pack.` +
      (created ? ` ${created} ${created === 1 ? 'is' : 'are'} new in the catalog.` : ''),
  );
  ctx.redirect(back);
}
