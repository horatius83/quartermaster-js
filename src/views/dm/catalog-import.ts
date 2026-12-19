// Importing a CSV file into the item catalog: the form that takes the file, on the catalog page, and the page where its
// items are checked and corrected before any is added (handlers/catalog-import.ts).

import type { Ctx } from '../../http/context.js';
import { attr, html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { fmtWeight } from '../../lib/text.js';
import { CATALOG_CSV_COLUMNS, type CatalogLine } from '../../repo/catalog-csv.js';
import type { SuggestRow } from '../../repo/catalog.js';
import { MAX_IMPORT_LINES } from '../../repo/csv-import.js';
import type { Category } from '../../repo/types.js';
import { csvFields, resumeImport, reviewForm } from '../partials/csv.js';

/** A line of an import as the review page shows it, and as it posts it back. */
export interface CatalogImportRow extends CatalogLine {
  /** Its place on the page, which names its fields: rows[key][…]. */
  key: number;
  /** Whether it's ticked to be added. */
  include: boolean;
  /** The catalog's item of that name, if it has one. */
  existing: SuggestRow | null;
  problems: string[];
}

const CONFIRM = '/dm/catalog/import/confirm';
/** What the browser keeps an unfinished import as: each campaign's catalog has its own. */
const draftOf = (campaign: number) => `catalog-${campaign}`;

/** The form on the catalog page that takes a CSV file to import. */
export function catalogImportForm(ctx: Ctx, campaign: number): Html {
  return html`${resumeImport(ctx, { action: CONFIRM, draft: draftOf(campaign) })}
<details class="card card-dashed card-stack" id="import">
  <summary class="section-title" style="font-size:24px;cursor:pointer">Import items from a CSV file</summary>
  <p class="muted small" style="margin:0">
    One item to a line, under a header row naming the columns: ${CATALOG_CSV_COLUMNS.join(', ')}. Only Name is needed, and
    columns can come in any order. Put quotes around several tags, like "simple, ranged". You’ll check the items before any
    is added. At most ${MAX_IMPORT_LINES} at a time.
  </p>
  <form class="card-stack" method="post" action="${ctx.url('/dm/catalog/import')}">
    ${ctx.csrfField()}
    ${csvFields('Name,Category,Weight,Price,Description,Tags\nMoon lantern,Adventuring Gear,2,15 gp,Glows at night.,"light, magic"')}
    <div><button class="btn btn-primary" type="submit">Check the items</button></div>
  </form>
</details>`;
}

/** One line of the import, with its fields named rows[key][…]. */
function rowView(r: CatalogImportRow, categories: Category[]): Html {
  const f = (name: string) => `rows[${r.key}][${name}]`;
  return html`<li class="import-row import-row-catalog">
  <div class="import-tick">
    <input type="hidden" name="${f('include')}" value="0">
    <input type="checkbox" name="${f('include')}" value="1" aria-label="Add line ${r.line}: ${r.name}"${attr('checked', r.include)}>
  </div>
  <div class="import-item">
    <input type="hidden" name="${f('line')}" value="${r.line}">
    <input type="hidden" name="${f('csv_category')}" value="${r.csvCategory}">
    <label class="field">Line ${r.line}
      <input name="${f('name')}" value="${r.name}" maxlength="150">
    </label>
    ${
      r.existing
        ? html`<div style="margin-top:6px"><span class="status status-pending">Already in the catalog</span></div>
    <div class="muted small">${r.existing.category} · ${coins(Number(r.existing.price_cp))} · ${fmtWeight(r.existing.weight)}</div>`
        : ''
    }
    ${r.problems.length ? html`<ul class="import-problems small">${join(r.problems.map((p) => html`<li>${p}</li>`))}</ul>` : ''}
  </div>
  <label class="field import-category">Category
    <select name="${f('category_id')}" aria-label="Category of ${r.name}">
      ${r.categoryId === null ? html`<option value="" selected>Choose one…</option>` : ''}
      ${join(categories.map((c) => html`<option value="${Number(c.id)}"${attr('selected', Number(c.id) === r.categoryId)}>${c.name}</option>`))}
    </select>
  </label>
  <label class="field">Weight (lb)
    <input name="${f('weight')}" value="${r.weight}" inputmode="decimal" placeholder="0" aria-label="Weight of ${r.name}, in pounds">
  </label>
  <label class="field">Price
    <input name="${f('price')}" value="${r.price}" placeholder="15 gp" aria-label="Price of ${r.name}">
  </label>
  <div class="import-more">
    <label class="field">Description
      <textarea name="${f('description')}" rows="2" maxlength="1000" aria-label="Description of ${r.name}">${r.description}</textarea>
    </label>
    <label class="field">Tags, separated by commas
      <input name="${f('tags')}" value="${r.tags}" maxlength="255" aria-label="Tags of ${r.name}">
    </label>
  </div>
</li>`;
}

/** The import's items, to check and correct before they're added. */
export function catalogImportView(ctx: Ctx, p: { id: string; campaign: number; rows: CatalogImportRow[]; ignored: string[]; categories: Category[] }): Html {
  const known = p.rows.filter((r) => r.existing).length;
  return html`<main class="main">
  <header class="page-head">
    <div>
      <h1 class="page-title">Import into the Item Catalog</h1>
      <a class="small" href="${ctx.url('/dm/catalog')}">Back to the catalog</a>
    </div>
  </header>

  <p>
    ${p.rows.length === 1 ? '1 line' : `${p.rows.length} lines`} in the file.
    ${
      known
        ? html`<strong>${known === 1 ? '1 is' : `${known} are`} already in the catalog</strong> and won’t be changed. To add one as
    an item of its own, give it another name and tick it.`
        : ''
    }
    Ticked lines are added to this campaign’s catalog.
  </p>
  ${p.ignored.length ? html`<p class="muted small" style="margin:0">Columns not used: ${p.ignored.join(', ')}.</p>` : ''}

  ${reviewForm(
    ctx,
    { action: CONFIRM, draft: draftOf(p.campaign), id: p.id },
    html`<ul class="import-list">
      ${join(p.rows.map((r) => rowView(r, p.categories)))}
    </ul>
    <div class="form-row">
      <button class="btn btn-primary" type="submit">Add to the catalog</button>
      <a class="link-btn" href="${ctx.url('/dm/catalog')}" data-import-discard="${draftOf(p.campaign)}" style="display:inline-flex;align-items:center">Cancel</a>
    </div>`,
  )}
</main>`;
}
