// A pack as a CSV file: what My pack exports, and what the DM imports into a character's pack. The two use the same
// columns, so a file exported from one pack can be imported into another.

import type { Ctx } from '../http/context.js';
import { toCsv } from '../lib/csv.js';
import { coins } from '../lib/money.js';
import { fmtDecimal2 } from '../lib/text.js';
import { allSuggestions, type SuggestRow } from './catalog.js';
import { CATEGORY_COLUMN, categoryNamed, ITEM_COLUMN, parseImportPrice, parseWeight, PRICE_COLUMN, readCsvTable, WEIGHT_COLUMN, type CsvColumn } from './csv-import.js';
import type { StackRow } from './inventory.js';
import type { Category } from './types.js';

/** The columns, in the order an export writes them and a file without a header row is read. */
export const PACK_CSV_COLUMNS = ['Item', 'Quantity', 'Category', 'Weight each (lb)', 'Value each', 'Notes'] as const;

/** The most of one thing a line may add. */
export const MAX_IMPORT_QTY = 100_000;

/** A pack's stacks as CSV, with a header row. */
export function packCsv(rows: readonly StackRow[]): string {
  return toCsv([
    PACK_CSV_COLUMNS,
    ...rows.map((r) => [r.name, Number(r.quantity), r.category, fmtDecimal2(r.weight), coins(Number(r.price_cp)), r.notes]),
  ]);
}

const COLUMNS: CsvColumn<'item' | 'quantity' | 'category' | 'weight' | 'price' | 'notes'>[] = [
  ITEM_COLUMN,
  { key: 'quantity', is: (h) => ['quantity', 'qty', 'count', 'amount', 'number', 'howmany'].includes(h) },
  CATEGORY_COLUMN,
  WEIGHT_COLUMN,
  PRICE_COLUMN,
  { key: 'notes', is: (h) => ['notes', 'note', 'comment', 'comments'].includes(h) },
];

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

/**
 * Read the lines of an imported CSV file (see readCsvTable). Throws nothing: what can't be read is a problem on its
 * line, or in `error` for the file as a whole.
 */
export function readPackCsv(text: string, categories: readonly Category[]): { lines: ImportLine[]; error: string | null } {
  const table = readCsvTable(text, COLUMNS);
  const lines = table.lines.map(({ line, name, cell }): ImportLine => {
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

    const pounds = parseWeight(cell('weight'));
    if (pounds === null && cell('weight') !== '') {
      problems.push(`The weight “${cell('weight')}” isn’t a number of pounds.`);
    }

    let value = cell('price').slice(0, 40);
    if (value !== '' && parseImportPrice(value) === null) {
      problems.push(`The value “${value}” isn’t a price, like “15 gp” or “1 gp 5 sp”.`);
      value = '';
    }

    return {
      line,
      name: name.slice(0, 150),
      quantity,
      notes: cell('notes').slice(0, 255),
      categoryId,
      weight: pounds === null ? '' : String(pounds),
      value,
      problems,
    };
  });
  return { lines, error: table.error };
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

/** A name with only its letters and digits, lowercase, so "Long sword" and "Longsword" are the same. */
const squash = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Catalog items whose names share the most words with `name`, best first: what a name not in the catalog might have
 * meant, such as "Longsword" for "Long sword +1" or "Potion of Healing" for "Healing potions". The catalog is read and
 * prepared once per request, as an import looks for matches for each of its lines.
 */
export async function closeMatches(ctx: Ctx, name: string, limit = 5): Promise<SuggestRow[]> {
  const words = nameWords(name);
  if (words.length === 0) return [];
  const joined = words.join('');
  const catalog = await ctx.remember('catalog-match-names', async () =>
    (await allSuggestions(ctx)).map((row) => ({ row, squashed: squash(row.name), words: nameWords(row.name).length })),
  );
  return catalog
    .map((c) => ({
      ...c,
      // A name that holds all the words run together ("long sword" in "Longsword") beats one that only has them all.
      hits: words.filter((w) => c.squashed.includes(w)).length + (words.length > 1 && c.squashed.includes(joined) ? 1 : 0),
    }))
    .filter((c) => c.hits > 0)
    // Of two with as many words in common, the one with fewer words of its own is the closer.
    .sort((a, b) => b.hits - a.hits || a.words - b.words || a.row.name.localeCompare(b.row.name))
    .slice(0, limit)
    .map((c) => c.row);
}
