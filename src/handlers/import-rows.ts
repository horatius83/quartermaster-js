// The rows of an import's review page, posted back as rows[n][field].

import type { Ctx } from '../http/context.js';
import { clip } from '../lib/text.js';
import { MAX_IMPORT_LINES } from '../repo/csv-import.js';

export interface PostedImportRow {
  /** n: its place on the page. */
  key: number;
  /** One of its fields, trimmed, and cut to `max` characters if given. */
  str: (field: string, max?: number) => string;
}

/** The rows posted, in their order on the page. */
export function postedImportRows(ctx: Ctx): PostedImportRow[] {
  const posted = ctx.body.rows;
  if (!posted || typeof posted !== 'object') return [];
  return Object.entries(posted as Record<string, unknown>)
    .filter(([key, row]) => /^\d+$/.test(key) && row && typeof row === 'object')
    .slice(0, MAX_IMPORT_LINES)
    .map(([key, row]) => ({
      key: Number(key),
      str: (field, max) => {
        const v = (row as Record<string, unknown>)[field];
        const text = typeof v === 'string' ? v.trim() : '';
        return max === undefined ? text : clip(text, max);
      },
    }));
}
