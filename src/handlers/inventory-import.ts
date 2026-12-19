// Putting many items in a character's pack at once, from a CSV file. The file is read into a review page, where each
// line is matched to the catalog by name: a line whose item isn't there can be pointed at a catalog item that is (a
// close match, or a search), or added to the catalog as it is. Nothing goes in the pack until the DM confirms.

import type { Ctx } from '../http/context.js';
import { isNumeric, parsePrice } from '../lib/money.js';
import { clip } from '../lib/text.js';
import { campaignRuleset } from '../repo/campaigns.js';
import { characterById } from '../repo/characters.js';
import { addToInventory, asLanded, lockPack } from '../repo/inventory.js';
import { categories, categoryById, findOrCreateItem, itemByName, SERVICE_SLUG } from '../repo/items.js';
import { logInventory } from '../repo/log.js';
import { closeMatches, MAX_IMPORT_LINES, MAX_IMPORT_QTY, readPackCsv } from '../repo/pack-csv.js';
import type { Category, Character } from '../repo/types.js';
import { importReviewView, type ImportRow } from '../views/dm/inventory-import.js';

async function characterOr404(ctx: Ctx, id: number): Promise<Character> {
  return (await characterById(ctx, id)) ?? (await ctx.abort(404, 'No such character.'));
}

/** The categories a new item may go in: any but services, which never go in a pack. */
async function packCategories(ctx: Ctx): Promise<Category[]> {
  return (await categories(ctx)).filter((c) => c.slug !== SERVICE_SLUG);
}

/** Where a new item goes when the file names no category: Adventuring Gear, or the first there is. */
function defaultCategory(cats: Category[]): number {
  return Number((cats.find((c) => c.slug === 'gear') ?? cats[0])!.id);
}

/** Look a row's item up in the catalog, with close matches to offer when it isn't there. */
async function matched(ctx: Ctx, row: Omit<ImportRow, 'found' | 'matches'>): Promise<ImportRow> {
  const found = row.item === '' ? null : await itemByName(ctx, row.item, await campaignRuleset(ctx));
  return { ...row, found, matches: found || row.item === '' ? [] : await closeMatches(ctx, row.item) };
}

/** Read a CSV file (pasted, or read into the form by assets/app.js) and show its lines to check. */
export async function dmInventoryImport(ctx: Ctx, characterId: number): Promise<void> {
  const char = await characterOr404(ctx, characterId);
  const back = `/dm/inventory/${characterId}`;
  const { lines, error } = readPackCsv(ctx.postedString('csv'), await categories(ctx));
  if (error) {
    ctx.flash(error, 'error');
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
  await ctx.page(importReviewView(ctx, { char, rows, categories: cats }), `Import into ${char.name}’s pack`, 'inventory');
}

/** A text field of a posted row, trimmed and cut to `max`. */
function rowStr(row: Record<string, unknown>, key: string, max: number): string {
  const v = row[key];
  return typeof v === 'string' ? clip(v.trim(), max) : '';
}

/** The rows as posted from the review page, in their order there. */
function postedRows(ctx: Ctx, cats: Category[]): Omit<ImportRow, 'found' | 'matches'>[] {
  const posted = ctx.body.rows;
  if (!posted || typeof posted !== 'object') return [];
  return Object.entries(posted as Record<string, unknown>)
    .filter(([key, row]) => /^\d+$/.test(key) && row && typeof row === 'object')
    .slice(0, MAX_IMPORT_LINES)
    .map(([key, value]) => {
      const row = value as Record<string, unknown>;
      const categoryId = Number(rowStr(row, 'category_id', 20));
      return {
        key: Number(key),
        line: Number(rowStr(row, 'line', 10)) || 0,
        csvName: rowStr(row, 'csv_name', 150),
        item: rowStr(row, 'item', 150).replace(/\s+/g, ' '),
        quantity: rowStr(row, 'quantity', 20),
        notes: rowStr(row, 'notes', 255),
        categoryId: cats.some((c) => Number(c.id) === categoryId) ? categoryId : defaultCategory(cats),
        weight: rowStr(row, 'weight', 20),
        value: rowStr(row, 'price', 40),
        include: rowStr(row, 'include', 1) === '1',
        wasFound: rowStr(row, 'was_found', 1) === '1',
        problems: [],
      };
    });
}

/** What stops a row going in the pack as it stands, if anything. */
async function rowProblems(ctx: Ctx, r: ImportRow): Promise<string[]> {
  const problems: string[] = [];
  if (r.item === '') return ['Type the name of the item, or untick it to leave it out.'];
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
  if (r.weight !== '' && !(isNumeric(r.weight) && Number(r.weight) >= 0)) {
    problems.push('Make the weight a number of pounds, or leave it blank.');
  }
  if (r.value !== '' && parsePrice(r.value) === null) {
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
    await ctx.page(importReviewView(ctx, { char, rows, categories: cats }), `Import into ${char.name}’s pack`, 'inventory');
  }

  const { added, created } = await ctx.db.transaction(async () => {
    await lockPack(ctx, Number(char.campaign_id), characterId);
    let added = 0;
    let created = 0;
    for (const r of included) {
      // Looked up again if it wasn't found: an earlier line of the file can have added it to the catalog.
      const { item, created: isNew } = r.found
        ? { item: r.found, created: false }
        : await findOrCreateItem(ctx, r.item, r.categoryId, r.weight === '' ? 0 : Number(r.weight), parsePrice(r.value) ?? 0);
      if (isNew) created++;
      const landed = await addToInventory(ctx, characterId, Number(item.id), Number(r.quantity), r.notes);
      await logInventory(ctx, characterId, 'give', { item: landed, qty: landed.qty, notes: r.notes, detail: asLanded('From a CSV file', landed) });
      added += landed.qty;
    }
    return { added, created };
  });

  const lines = included.length === 1 ? '1 line' : `${included.length} lines`;
  ctx.flash(
    `Added ${added} ${added === 1 ? 'item' : 'items'} (${lines}) to ${char.name}’s pack.` +
      (created ? ` ${created} ${created === 1 ? 'is' : 'are'} new in the catalog.` : ''),
  );
  ctx.redirect(`/dm/inventory/${characterId}`);
}
