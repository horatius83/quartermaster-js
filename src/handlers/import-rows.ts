// What the two CSV imports (inventory-import.ts and catalog-import.ts) share: their review page, and what it posts back.

import { randomBytes } from 'node:crypto';
import type { Ctx } from '../http/context.js';
import { MAX_IMPORT_LINES } from '../repo/csv-import.js';

export interface PostedImportRow {
  /** n: its place on the page. */
  key: number;
  /** One of its fields, trimmed. It isn't cut to fit, so what's too long can be shown again to shorten. */
  str: (field: string) => string;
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
      str: (field) => {
        const v = (row as Record<string, unknown>)[field];
        return typeof v === 'string' ? v.trim() : '';
      },
    }));
}

/** The most text a review page may hold, as a form sends it: it posts all of it back, inside the app's 1 MB limit. */
const MAX_REVIEW_TEXT = 700_000;
export const TOO_MUCH_TEXT = 'That file has too much text for one import. Split it into smaller files.';

/** Whether a review page with all these texts on it would be too much to post back. */
export function tooMuchText(texts: readonly string[]): boolean {
  return new URLSearchParams(texts.map((t): [string, string] => ['', t])).toString().length > MAX_REVIEW_TEXT;
}

/**
 * An import's review page is drawn by a POST, so its own address has nothing to show for a reload or Back. Keep the
 * address on the page its form is on, which offers to carry on with it (see the imports in assets/app.js).
 */
export function reviewAddress(ctx: Ctx, formPage: string, again: boolean): void {
  ctx.res.set(again ? 'HX-Replace-Url' : 'HX-Push-Url', ctx.url(formPage));
}

/** How many finished imports a session remembers. */
const IMPORTS_REMEMBERED = 20;

/** An id for a review page to post back, so that an import sent twice is only added once. */
export const newImportId = () => randomBytes(12).toString('hex');

export function postedImportId(ctx: Ctx): string {
  const id = ctx.postStr('import_id', 40);
  return /^[0-9a-f]+$/.test(id) ? id : newImportId();
}

/** Send an import that's already been added (by a double click, say) to `formPage`, whose toast may still say what it added. */
export function refuseRepeat(ctx: Ctx, id: string, formPage: string): void {
  if (!ctx.session.imports_done?.includes(id)) return;
  if (!ctx.session.flash?.length) ctx.flash('That import has already been added.', 'error');
  ctx.redirect(formPage);
}

export function importDone(ctx: Ctx, id: string): void {
  ctx.session.imports_done = [...(ctx.session.imports_done ?? []), id].slice(-IMPORTS_REMEMBERED);
}
