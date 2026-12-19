// Adding many items to the campaign's catalog at once, from a CSV file. The file is read into a review page, where the
// DM corrects what couldn't be used; nothing is added until they confirm. It only ever adds: a line whose name the
// catalog already has starts unticked, and can't be added without another name.

import { DbError } from '../db/index.js';
import type { Ctx } from '../http/context.js';
import { charLength, parseTags } from '../lib/text.js';
import { campaignId, campaignRuleset } from '../repo/campaigns.js';
import { catalogByName, catalogNameKey } from '../repo/catalog.js';
import { readCatalogCsv } from '../repo/catalog-csv.js';
import { parseImportPrice, parseWeight } from '../repo/csv-import.js';
import { categories, createItem, itemByName, MAX_TAG_LENGTH, setItemTags } from '../repo/items.js';
import { catalogImportView, type CatalogImportRow } from '../views/dm/catalog-import.js';
import { importDone, newImportId, postedImportId, postedImportRows, refuseRepeat, reviewAddress, TOO_MUCH_TEXT, tooMuchText } from './import-rows.js';

const FORM_PAGE = '/dm/catalog';

async function showRows(ctx: Ctx, id: string, rows: CatalogImportRow[], ignored: string[] | null = null): Promise<never> {
  reviewAddress(ctx, FORM_PAGE, ignored === null);
  const view = catalogImportView(ctx, { id, campaign: await campaignId(ctx), rows, ignored: ignored ?? [], categories: await categories(ctx) });
  return ctx.page(view, 'Import into the item catalog', 'catalog');
}

/** What stops a line being added as it stands, apart from its name being taken. */
function fieldProblems(r: CatalogImportRow): string[] {
  const problems: string[] = [];
  if (r.name === '') problems.push('Give the item a name, or untick it to leave it out.');
  if (charLength(r.name) > 150) problems.push('Keep the name to 150 characters.');
  if (r.categoryId === null) problems.push(r.csvCategory === '' ? 'Choose a category.' : `There’s no “${r.csvCategory}” category. Choose one.`);
  if (r.weight !== '' && parseWeight(r.weight) === null) problems.push('Make the weight a number of pounds, or leave it blank.');
  if (r.price !== '' && parseImportPrice(r.price) === null) {
    problems.push('Write the price like “15 gp”, “5 sp” or “1 gp 5 sp”, or leave it blank.');
  }
  if (charLength(r.description) > 1000) problems.push('Keep the description to 1,000 characters.');
  if (parseTags(r.tags).some((tag) => charLength(tag) > MAX_TAG_LENGTH)) {
    problems.push(`Keep each tag to ${MAX_TAG_LENGTH} characters. Separate tags with commas.`);
  }
  return problems;
}

/** Read a CSV file (pasted, or read into the form by assets/app.js) and show its items to check. */
export async function dmCatalogImport(ctx: Ctx): Promise<void> {
  const csv = ctx.postedString('csv');
  const { lines, ignored, error } = readCatalogCsv(csv, await categories(ctx));
  const problem = error ?? (tooMuchText([csv]) ? TOO_MUCH_TEXT : null);
  if (problem) {
    ctx.flash(problem, 'error');
    ctx.redirect(FORM_PAGE);
  }
  const catalog = await catalogByName(ctx);
  const seen = new Map<string, number>();
  const rows = lines.map((l, key): CatalogImportRow => {
    const nameKey = catalogNameKey(l.name);
    const existing = catalog.get(nameKey) ?? null;
    const earlier = seen.get(nameKey);
    if (earlier === undefined) seen.set(nameKey, l.line);
    const row: CatalogImportRow = { ...l, key, existing, include: !existing && earlier === undefined, problems: [] };
    if (row.include) row.problems = fieldProblems(row);
    else if (!existing) row.problems = [`Line ${earlier} has this name too, so this one is unticked.`];
    return row;
  });
  await showRows(ctx, newImportId(), rows, ignored);
}

/** The rows as posted from the review page. */
async function postedRows(ctx: Ctx): Promise<CatalogImportRow[]> {
  const cats = await categories(ctx);
  const catalog = await catalogByName(ctx);
  return postedImportRows(ctx).map(({ key, str }) => {
    const name = str('name').replace(/\s+/g, ' ');
    const categoryId = Number(str('category_id'));
    return {
      key,
      line: Number(str('line')) || 0,
      name,
      categoryId: cats.some((c) => Number(c.id) === categoryId) ? categoryId : null,
      csvCategory: str('csv_category'),
      weight: str('weight'),
      price: str('price'),
      description: str('description').replaceAll('\r\n', '\n'),
      tags: str('tags'),
      include: str('include') === '1',
      existing: catalog.get(catalogNameKey(name)) ?? null,
      problems: [],
    };
  });
}

const TAKEN = 'The catalog already has an item with this name. Give this one another, or untick it.';

/** The database counts a name as taken, though catalogNameKey() didn't: names that differ only in their accents, say. */
class NameTaken extends Error {}

/**
 * The review page's answer: add every ticked line, or show the page again if any of them needs another look. Carrying on
 * with an import left unfinished (action=check) shows it again whatever it holds.
 */
export async function dmCatalogImportConfirm(ctx: Ctx): Promise<void> {
  const id = postedImportId(ctx);
  refuseRepeat(ctx, id, FORM_PAGE);
  const checkOnly = ctx.postStr('action', 10) === 'check';
  const rows = await postedRows(ctx);
  const included = rows.filter((r) => r.include);
  if (rows.length === 0) ctx.redirect(FORM_PAGE);
  if (included.length === 0 && !checkOnly) {
    ctx.flash('Tick at least one item to add.', 'error');
    await showRows(ctx, id, rows);
  }

  const seen = new Map<string, number>();
  for (const r of included) {
    r.problems = fieldProblems(r);
    const nameKey = catalogNameKey(r.name);
    const earlier = seen.get(nameKey);
    if (r.existing) r.problems.push(TAKEN);
    else if (r.name !== '' && earlier !== undefined) r.problems.push(`Line ${earlier} has this name too. Change one, or untick it.`);
    else seen.set(nameKey, r.line);
  }
  if (checkOnly) await showRows(ctx, id, rows);
  const lookAgain = 'Some items need another look before they can be added. Nothing has been added yet.';
  if (included.some((r) => r.problems.length > 0)) {
    ctx.flash(lookAgain, 'error');
    await showRows(ctx, id, rows);
  }

  const ruleset = await campaignRuleset(ctx);
  const campaign = await campaignId(ctx);
  let adding = included[0]!;
  try {
    await ctx.db.transaction(async () => {
      for (const r of included) {
        adding = r;
        if (await itemByName(ctx, r.name, ruleset)) throw new NameTaken();
        const weight = parseWeight(r.weight) ?? 0;
        const price = parseImportPrice(r.price) ?? 0;
        const item = await createItem(ctx, ruleset, r.name, r.categoryId!, weight, price, r.description, campaign);
        await setItemTags(ctx, Number(item.id), parseTags(r.tags));
      }
    });
  } catch (e) {
    // A DbError: someone added the name between the check and the insert.
    if (!(e instanceof NameTaken) && !(e instanceof DbError && (await itemByName(ctx, adding.name, ruleset)))) throw e;
    adding.problems.push(TAKEN);
    ctx.flash(lookAgain, 'error');
    await showRows(ctx, id, rows);
  }
  importDone(ctx, id);

  ctx.flash(`Added ${included.length} ${included.length === 1 ? 'item' : 'items'} to the catalog.`);
  ctx.redirect(FORM_PAGE);
}
