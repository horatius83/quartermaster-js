// Reading the CSV files DMs import: into a pack (pack-csv.ts) or the item catalog (catalog-csv.ts). Each says which
// columns it takes; this finds them in the file and reads the kinds of cell the two share.

import { parseCsv } from '../lib/csv.js';
import { isNumeric, parsePrice } from '../lib/money.js';
import type { Category } from './types.js';

/** The most lines one import may hold. */
export const MAX_IMPORT_LINES = 500;

/** The most an item can weigh or cost: what MySQL's items.weight and items.price_cp columns hold. */
const MAX_WEIGHT = 999_999.99;
const MAX_PRICE_CP = 2_147_483_647;

/** A column an import takes, and how to tell it by its header: lowercase, with only its letters and digits. */
export interface CsvColumn<C extends string> {
  key: C;
  is: (header: string) => boolean;
}

/** Columns both imports take. */
export const ITEM_COLUMN: CsvColumn<'item'> = { key: 'item', is: (h) => ['item', 'items', 'name', 'itemname'].includes(h) };
export const CATEGORY_COLUMN: CsvColumn<'category'> = { key: 'category', is: (h) => ['category', 'type', 'kind'].includes(h) };
export const WEIGHT_COLUMN: CsvColumn<'weight'> = { key: 'weight', is: (h) => /^(weight|wt)/.test(h) || h === 'lb' || h === 'lbs' };
export const PRICE_COLUMN: CsvColumn<'price'> = { key: 'price', is: (h) => /^(value|price|cost)/.test(h) };

/** A line of the file: where it is, the item it names, and its cells, trimmed ('' where it has none). */
export interface CsvLine<C extends string> {
  line: number;
  name: string;
  cell: (column: C) => string;
}

export interface CsvTable<C extends string> {
  lines: CsvLine<C>[];
  /** Headers of columns that aren't read, as the file writes them. */
  ignored: string[];
  /** What's wrong with the file as a whole, when it can't be read. */
  error: string | null;
}

/**
 * Read a CSV file's lines. A first row naming an Item (or Name) column is a header, and says which column is which;
 * otherwise the columns are taken in the order given. Lines with no item are skipped.
 */
export function readCsvTable<C extends string>(text: string, columns: readonly CsvColumn<C | 'item'>[]): CsvTable<C | 'item'> {
  const fail = (error: string) => ({ lines: [], ignored: [], error });
  const records = parseCsv(text);
  if (records.length === 0) return fail('That file has nothing in it.');

  let order: (C | 'item' | null)[] = columns.map((c) => c.key);
  let ignored: string[] = [];
  const headers = records[0]!.fields;
  const named = headers.map((cell) => {
    const h = cell.toLowerCase().replace(/[^a-z0-9]/g, '');
    return columns.find((c) => c.is(h))?.key ?? null;
  });
  if (named.includes('item')) {
    order = named;
    ignored = headers.filter((h, i) => h !== '' && named[i] === null);
    records.shift();
  } else if (named.filter((c) => c !== null).length >= 2) {
    return fail('The first row looks like column names, but none is Item or Name, so there’s no telling which column holds the items.');
  }

  const lines: CsvLine<C | 'item'>[] = [];
  for (const { line, fields } of records) {
    const cell = (column: C | 'item') => {
      const i = order.indexOf(column);
      return i >= 0 ? (fields[i] ?? '').trim() : '';
    };
    const name = cell('item').replace(/\s+/g, ' ');
    if (name === '') continue;
    if (lines.length === MAX_IMPORT_LINES) {
      return fail(`That file has more than ${MAX_IMPORT_LINES} items. Split it into smaller files.`);
    }
    lines.push({ line, name, cell });
  }
  return lines.length === 0 ? fail('No items in that file. Each line needs an item’s name.') : { lines, ignored, error: null };
}

/** Find a category by name or slug, singular or plural, any case. */
export function categoryNamed(categories: readonly Category[], text: string): Category | null {
  const want = text.toLowerCase().replace(/s$/, '');
  return categories.find((c) => [c.name.toLowerCase(), c.slug].some((n) => n.replace(/s$/, '') === want)) ?? null;
}

/** Where a new item goes when the file names no category: Adventuring Gear, or the first there is. */
export function defaultCategory(categories: readonly Category[]): number {
  return Number((categories.find((c) => c.slug === 'gear') ?? categories[0])!.id);
}

/** A weight in pounds, like "3", "0.5 lb" or "2 lbs", to the hundredth, or null for anything else (or too much to store). */
export function parseWeight(text: string): number | null {
  const number = text.trim().replace(/\s*(lb|lbs|pounds?)\.?$/i, '');
  if (!isNumeric(number)) return null;
  const weight = Math.round(Number(number) * 100) / 100;
  return weight >= 0 && weight <= MAX_WEIGHT ? weight : null;
}

/** A price, like "15 gp", in copper, or null for anything else (or more than can be stored). */
export function parseImportPrice(text: string): number | null {
  const price = parsePrice(text, true);
  return price !== null && price >= 0 && price <= MAX_PRICE_CP ? price : null;
}
