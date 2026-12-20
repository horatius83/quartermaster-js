// Reading the CSV files DMs import: into a pack (pack-csv.ts) or the item catalog (catalog-csv.ts). Each says which
// columns it takes; this finds them in the file and reads the kinds of cell the two share.

import { parseCsv, type ParsedCsv } from '../lib/csv.js';
import { isNumeric, parsePrice } from '../lib/money.js';
import type { Category } from './types.js';

/** The most lines one import may hold. */
export const MAX_IMPORT_LINES = 500;

/** The most an item can weigh or cost: what MySQL's items.weight and items.price_cp columns hold. */
const MAX_WEIGHT = 999_999.99;
const MAX_PRICE_CP = 2_147_483_647;

/** The longest weight or price that's read. Anything longer isn't one, and could take minutes to make sure of. */
const MAX_NUMBER_TEXT = 40;

/** A column an import takes, and how to tell it by its header. */
export interface CsvColumn<C extends string> {
  key: C;
  /** What it's called, the plainest name first, as headerName() writes them. The plainest in the file is used. */
  names: readonly string[];
  /** Headers that will do when none of those is there, such as "Price per unit". */
  like?: RegExp;
  /** The units its header may name (see headerUnit), which then go on the end of bare numbers: "5" under "Price (sp)" is "5 sp". */
  units?: Readonly<Record<string, string>>;
  /** Whether its cells keep their line breaks. In the others a break becomes a space, as they're edited on one line. */
  lines?: boolean;
}

const COINS = {
  gp: 'gp', gold: 'gp', sp: 'sp', silver: 'sp', cp: 'cp', copper: 'cp',
  // Not coins the app takes: on a bare number they make it one to put right, where without them it would read as gold.
  pp: 'pp', platinum: 'pp', ep: 'ep', electrum: 'ep',
} as const;
const WEIGHTS = {
  // Pounds go without saying.
  lb: '', lbs: '', pound: '', pounds: '',
  // Not taken either.
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg', g: 'g', gram: 'g', grams: 'g',
  oz: 'oz', ounce: 'oz', ounces: 'oz', stone: 'stone', st: 'stone', ton: 'tons', tons: 'tons', tonne: 'tonnes', tonnes: 'tonnes',
} as const;

/** Columns both imports take. */
export const ITEM_COLUMN: CsvColumn<'item'> = { key: 'item', names: ['item', 'name', 'itemname', 'items'] };
export const CATEGORY_COLUMN: CsvColumn<'category'> = { key: 'category', names: ['category', 'type', 'kind'] };
export const WEIGHT_COLUMN: CsvColumn<'weight'> = { key: 'weight', names: ['weight', 'wt', 'lb', 'lbs'], like: /^(weight|wt)/, units: WEIGHTS };
export const PRICE_COLUMN: CsvColumn<'price'> = { key: 'price', names: ['price', 'cost', 'value'], like: /^(value|price|cost)/, units: COINS };

/** A header's words, lowercase: "Weight each (lb)", "weight_lb" and "WeightLb" all have "weight" and "lb". */
function headerWords(header: string): string[] {
  return header
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '');
}

/** A column's name from its header, without the unit or that it's for one of them: "price" for "Price each (gp)". */
function headerName(column: CsvColumn<string>, words: readonly string[]): string {
  const name = words.filter((w) => !(column.units && (Object.hasOwn(column.units, w) || ['each', 'per', 'in', 'unit'].includes(w)))).join('');
  return name === '' ? words.join('') : name;
}

/** The unit a column's header names, if it names one. One that names two, like "Price (gp/sp)", says nothing. */
function headerUnit(column: CsvColumn<string>, header: string): string | null {
  const named = new Set(headerWords(header).flatMap((w) => (column.units && Object.hasOwn(column.units, w) ? [column.units[w]!] : [])));
  return named.size === 1 ? [...named][0]! : null;
}

/** Which of the headers is each column's: the one with its plainest name, or else the first that will do. */
function findColumns<C extends string>(headers: readonly string[], columns: readonly CsvColumn<C>[]): Map<C, number> {
  const found = new Map<C, number>();
  for (const column of columns) {
    const names = headers.map((h) => headerName(column, headerWords(h)));
    const plainest = column.names.find((n) => names.includes(n));
    const at = plainest !== undefined ? names.indexOf(plainest) : names.findIndex((n) => column.like?.test(n));
    if (at >= 0) found.set(column.key, at);
  }
  return found;
}

/**
 * Read the file by whichever separator it uses: commas, or the semicolons Excel writes where the comma is the decimal
 * mark, or the tabs between cells copied from a spreadsheet. Its header row shows which. Without one, tabs or semicolons
 * have to be on every line, as one can be in a name or a note.
 */
function parseAnyCsv(text: string, columns: readonly CsvColumn<string>[]): ParsedCsv {
  const [commas, tabs, semicolons] = [parseCsv(text), parseCsv(text, '\t'), parseCsv(text, ';')];
  const splits = ({ records }: ParsedCsv) => records.length > 0 && records.every((r) => r.fields.length > 1);
  return (
    [commas, tabs, semicolons].find(({ records: [first] }) => first && first.fields.length > 1 && findColumns(first.fields, columns).has('item')) ??
    (splits(tabs) ? tabs : splits(semicolons) && !splits(commas) ? semicolons : commas)
  );
}

/** A line of the file: where it is, the item it names, and its cells, trimmed ('' where it has none), as CsvColumn says. */
export interface CsvLine<C extends string> {
  line: number;
  name: string;
  cell: (column: C) => string;
}

export interface CsvTable<C extends string> {
  lines: CsvLine<C>[];
  /** Headers of columns that aren't used, as the file writes them. */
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
  const { records, unclosedQuote } = parseAnyCsv(text, columns);
  if (unclosedQuote !== null) {
    return fail(`Line ${unclosedQuote} has a quote mark (") that’s never closed, so the lines after it can’t be read. Close it, or take it out.`);
  }
  if (records.length === 0) return fail('That file has nothing in it.');

  let order = new Map(columns.map((c, i) => [c.key, i]));
  let headers: string[] = [];
  let ignored: string[] = [];
  const named = findColumns(records[0]!.fields, columns);
  if (named.has('item')) {
    order = named;
    headers = records.shift()!.fields;
    const used = new Set(named.values());
    ignored = headers.filter((h, i) => h !== '' && !used.has(i));
  } else if (named.size >= 2) {
    return fail('The first row looks like column names, but none is Item or Name, so there’s no telling which column holds the items.');
  }
  const units = new Map(columns.map((c) => [c.key, headerUnit(c, headers[order.get(c.key) ?? -1] ?? '')]));
  const keepLines = new Set(columns.filter((c) => c.lines).map((c) => c.key));

  const lines: CsvLine<C | 'item'>[] = [];
  for (const { line, fields } of records) {
    const cell = (column: C | 'item') => {
      const text = (fields[order.get(column) ?? -1] ?? '').trim();
      const unit = units.get(column);
      if (unit && /^\d[\d,]*(\.\d+)?$/.test(text)) return `${text} ${unit}`;
      return keepLines.has(column) ? text : text.replace(/[\r\n]+/g, ' ');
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
  if (text.length > MAX_NUMBER_TEXT) return null;
  const number = text.trim().replace(/\s*(lb|lbs|pounds?)\.?$/i, '');
  if (!isNumeric(number)) return null;
  const weight = Math.round(Number(number) * 100) / 100;
  return weight >= 0 && weight <= MAX_WEIGHT ? weight : null;
}

/** A price, like "15 gp", in copper, or null for anything else (or more than can be stored). */
export function parseImportPrice(text: string): number | null {
  const price = text.length > MAX_NUMBER_TEXT ? null : parsePrice(text, true);
  return price !== null && price >= 0 && price <= MAX_PRICE_CP ? price : null;
}
