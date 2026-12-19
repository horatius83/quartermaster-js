// Items for the catalog as a CSV file, which the DM imports on the catalog page (handlers/catalog-import.ts).

import type { Ctx } from '../http/context.js';
import { allSuggestions, type SuggestRow } from './catalog.js';
import { CATEGORY_COLUMN, categoryNamed, defaultCategory, ITEM_COLUMN, PRICE_COLUMN, readCsvTable, WEIGHT_COLUMN, type CsvColumn } from './csv-import.js';
import { srdNameKey } from './spells.js';
import type { Category } from './types.js';

/** The columns, in the order a file without a header row is read. */
export const CATALOG_CSV_COLUMNS = ['Name', 'Category', 'Weight (lb)', 'Price', 'Description', 'Tags'] as const;

const COLUMNS: CsvColumn<'item' | 'category' | 'weight' | 'price' | 'description' | 'tags'>[] = [
  ITEM_COLUMN,
  CATEGORY_COLUMN,
  WEIGHT_COLUMN,
  PRICE_COLUMN,
  { key: 'description', is: (h) => ['description', 'desc', 'details'].includes(h) },
  { key: 'tags', is: (h) => h === 'tags' || h === 'tag' },
];

/** A line of the file. Text is kept as the file has it, so what can't be used can be shown and put right. */
export interface CatalogLine {
  line: number;
  name: string;
  /** The category the file names, the default one when it names none, or null when there's none called that. */
  categoryId: number | null;
  /** What the file calls the category. */
  csvCategory: string;
  weight: string;
  price: string;
  description: string;
  tags: string;
}

/** Read the lines of a catalog CSV file, with what's wrong in `error` if it can't be read. */
export function readCatalogCsv(text: string, categories: readonly Category[]): { lines: CatalogLine[]; ignored: string[]; error: string | null } {
  const { lines, ignored, error } = readCsvTable(text, COLUMNS);
  return {
    ignored,
    error,
    lines: lines.map(({ line, name, cell }) => {
      const csvCategory = cell('category');
      const named = categoryNamed(categories, csvCategory);
      return {
        line,
        name,
        categoryId: csvCategory === '' ? defaultCategory(categories) : named ? Number(named.id) : null,
        csvCategory,
        weight: cell('weight'),
        price: cell('price'),
        description: cell('description').replace(/\r\n?/g, '\n'),
        tags: cell('tags'),
      };
    }),
  };
}

/** What two names share when the catalog counts them as the same: any case, and either kind of apostrophe. */
export const catalogNameKey = srdNameKey;

/** Every item in the current campaign's catalog, by catalogNameKey(). */
export async function catalogByName(ctx: Ctx): Promise<Map<string, SuggestRow>> {
  return new Map((await allSuggestions(ctx)).map((row) => [catalogNameKey(row.name), row]));
}
