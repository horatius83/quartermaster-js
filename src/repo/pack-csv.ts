// A pack as a CSV file: what My pack exports, and what the DM imports into a character's pack. The two use the same
// columns, so a file exported from one pack can be imported into another.

import type { Ctx } from '../http/context.js';
import { parseCsv, toCsv } from '../lib/csv.js';
import { coins, isNumeric, parsePrice } from '../lib/money.js';
import { fmtDecimal2 } from '../lib/text.js';
import { campaignRuleset } from './campaigns.js';
import type { SuggestRow } from './catalog.js';
import type { StackRow } from './inventory.js';
import type { Category } from './types.js';

/** The columns, in the order an export writes them and a file without a header row is read. */
export const PACK_CSV_COLUMNS = ['Item', 'Quantity', 'Category', 'Weight each (lb)', 'Value each', 'Notes'] as const;

/** The most lines one import may hold. */
export const MAX_IMPORT_LINES = 500;

/** The most of one thing a line may add. */
export const MAX_IMPORT_QTY = 100_000;

/** A pack's stacks as CSV, with a header row. */
export function packCsv(rows: readonly StackRow[]): string {
  return toCsv([
    PACK_CSV_COLUMNS,
    ...rows.map((r) => [r.name, Number(r.quantity), r.category, fmtDecimal2(r.weight), coins(Number(r.price_cp)), r.notes]),
  ]);
}

type Column = 'item' | 'quantity' | 'category' | 'weight' | 'value' | 'notes';
const POSITIONAL: Column[] = ['item', 'quantity', 'category', 'weight', 'value', 'notes'];

/** Which column a header cell names, or null for one this doesn't read. */
function headerColumn(cell: string): Column | null {
  const h = cell.toLowerCase().replace(/[^a-z]/g, '');
  if (['item', 'items', 'name', 'itemname'].includes(h)) return 'item';
  if (['quantity', 'qty', 'count', 'amount', 'number', 'howmany'].includes(h)) return 'quantity';
  if (['category', 'type', 'kind'].includes(h)) return 'category';
  if (h.startsWith('weight') || h.startsWith('wt') || h === 'lb' || h === 'lbs') return 'weight';
  if (h.startsWith('value') || h.startsWith('price') || h.startsWith('cost')) return 'value';
  if (['notes', 'note', 'comment', 'comments'].includes(h)) return 'notes';
  return null;
}

/** A line of an import, as read from the file and before it's matched to the catalog. */
export interface ImportLine {
  /** The line of the file it's on. */
  line: number;
  name: string;
  /** The quantity as a whole number in the field, or 1 when the file didn't give one that could be read. */
  quantity: string;
  notes: string;
  /** The category the file names, or null when it names none (or none there is). */
  categoryId: number | null;
  weight: string;
  value: string;
  /** What couldn't be read as it was, to show the DM. */
  problems: string[];
}

/** Find a category by name or slug, singular or plural, any case. */
function categoryNamed(categories: readonly Category[], text: string): Category | null {
  const want = text.toLowerCase().replace(/s$/, '');
  return categories.find((c) => [c.name.toLowerCase(), c.slug].some((n) => n.replace(/s$/, '') === want)) ?? null;
}

/**
 * Read the lines of an imported CSV file. A first row naming an Item (or Name) column is a header, and says which
 * column is which; otherwise the columns are taken in PACK_CSV_COLUMNS's order. Lines with no item are skipped. Throws
 * nothing: what can't be read is a problem on its line, or in `error` for the file as a whole.
 */
export function readPackCsv(text: string, categories: readonly Category[]): { lines: ImportLine[]; error: string | null } {
  const records = parseCsv(text);
  if (records.length === 0) return { lines: [], error: 'That file has nothing in it.' };

  let columns = POSITIONAL as (Column | null)[];
  const named = records[0]!.fields.map(headerColumn);
  if (named.includes('item')) {
    columns = named;
    records.shift();
  } else if (named.filter((c) => c !== null).length >= 2) {
    return { lines: [], error: 'The first row looks like column names, but none is Item or Name, so there’s no telling which column holds the items.' };
  }

  const lines: ImportLine[] = [];
  for (const { line, fields } of records) {
    const cell = (col: Column) => {
      const i = columns.indexOf(col);
      return i >= 0 ? (fields[i] ?? '').trim() : '';
    };
    const name = cell('item').replace(/\s+/g, ' ');
    if (name === '') continue;
    if (lines.length === MAX_IMPORT_LINES) {
      return { lines: [], error: `That file has more than ${MAX_IMPORT_LINES} items. Split it into smaller files.` };
    }
    const problems: string[] = [];

    let quantity = '1';
    const q = cell('quantity').replace(/^[x×]\s*|\s*[x×]$/gi, '').replaceAll(',', '');
    if (/^\d+$/.test(q) && Number(q) >= 1 && Number(q) <= MAX_IMPORT_QTY) {
      quantity = String(Number(q));
    } else if (q !== '') {
      problems.push(`The quantity “${cell('quantity')}” isn’t a whole number from 1 to ${MAX_IMPORT_QTY.toLocaleString('en')}.`);
    }

    let categoryId: number | null = null;
    const cat = cell('category');
    if (cat !== '') {
      const found = categoryNamed(categories, cat);
      if (found) categoryId = Number(found.id);
      else problems.push(`There’s no “${cat}” category.`);
    }

    let weight = cell('weight').replace(/\s*(lb|lbs|pounds?)\.?$/i, '');
    if (weight !== '' && !(isNumeric(weight) && Number(weight) >= 0)) {
      problems.push(`The weight “${cell('weight')}” isn’t a number of pounds.`);
      weight = '';
    }

    let value = cell('value').slice(0, 40);
    if (value !== '' && parsePrice(value) === null) {
      problems.push(`The value “${value}” isn’t a price, like “15 gp” or “1 gp 5 sp”.`);
      value = '';
    }

    lines.push({ line, name: name.slice(0, 150), quantity, notes: cell('notes').slice(0, 255), categoryId, weight, value, problems });
  }
  if (lines.length === 0) return { lines: [], error: 'No items in that file. Each line needs an item’s name.' };
  return { lines, error: null };
}

const STOP_WORDS = new Set(['of', 'the', 'and', 'with', 'for', 'from']);

/** The words of a name to look for in others: lowercase, 3 letters or more, plurals made singular. */
function nameWords(name: string): string[] {
  const words = name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return [...new Set(words)].slice(0, 6);
}

/**
 * Catalog items whose names share the most words with `name`, best first: what a name not in the catalog might have
 * meant, such as "Longsword" for "Long sword +1" or "Potion of Healing" for "Healing potions".
 */
export async function closeMatches(ctx: Ctx, name: string, limit = 5): Promise<SuggestRow[]> {
  const words = nameWords(name);
  if (words.length === 0) return [];
  // LIKE is only the rough cut; each candidate is then scored by the words it holds. The joined form also catches
  // "long sword" against "Longsword".
  const patterns = [...words, words.join('')].map((w) => '%' + w.replace(/[!%_]/g, '!$&') + '%');
  const rows = await ctx.db.all<SuggestRow>(
    `SELECT i.name, i.weight, i.price_cp, i.category_id, cat.name AS category
       FROM items i JOIN categories cat ON cat.id = i.category_id
      WHERE i.ruleset = ? AND (${patterns.map(() => "i.name LIKE ? ESCAPE '!'").join(' OR ')})
      LIMIT 300`,
    [await campaignRuleset(ctx), ...patterns],
  );
  const joined = words.join('');
  const scored = rows.map((r) => {
    const lower = r.name.toLowerCase();
    const squashed = lower.replace(/[^\p{L}\p{N}]+/gu, '');
    const hits = words.filter((w) => lower.includes(w)).length + (words.length > 1 && squashed.includes(joined) ? words.length : 0);
    // Of two with as many words in common, the one with fewer words of its own is the closer.
    return { r, hits, extra: nameWords(r.name).length };
  });
  return scored
    .sort((a, b) => b.hits - a.hits || a.extra - b.extra || a.r.name.localeCompare(b.r.name))
    .slice(0, limit)
    .map((s) => s.r);
}
