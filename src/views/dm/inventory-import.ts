// Importing a CSV file into a pack: the form that takes the file, on the pack's page, and the page that checks each
// line against the catalog before anything goes in (handlers/inventory-import.ts).

import type { Ctx } from '../../http/context.js';
import { html, join, raw, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { fmtWeight } from '../../lib/text.js';
import type { SuggestRow } from '../../repo/catalog.js';
import { MAX_IMPORT_LINES, PACK_CSV_COLUMNS } from '../../repo/pack-csv.js';
import type { Category, Character, Item } from '../../repo/types.js';
import { itemSuggest } from '../partials/items.js';

/** A line of an import as the review page shows it, and as it posts it back. */
export interface ImportRow {
  /** Its place on the page, which names its fields: rows[key][…]. */
  key: number;
  /** The line of the file it came from. */
  line: number;
  /** The item as the file named it. */
  csvName: string;
  /** The item to add: the file's name, or the catalog item the DM chose instead. */
  item: string;
  quantity: string;
  notes: string;
  /** Category, weight and value, for an item the catalog doesn't have yet. */
  categoryId: number;
  weight: string;
  value: string;
  /** Whether it's ticked to go in the pack. */
  include: boolean;
  /** Whether its item was in the catalog when the page was drawn. */
  wasFound: boolean;
  /** The catalog item of that name, if there is one. */
  found: Item | null;
  /** Catalog items it might have meant, when it isn't there. */
  matches: SuggestRow[];
  problems: string[];
}

/** The form on a pack's page that takes a CSV file to import. assets/app.js reads a chosen file into the text box. */
export function importForm(ctx: Ctx, char: Pick<Character, 'id' | 'name'>): Html {
  const id = Number(char.id);
  return html`<details class="card card-dashed card-stack" id="import">
  <summary class="section-title" style="font-size:24px;cursor:pointer">Import items from a CSV file</summary>
  <p class="muted small" style="margin:0">
    One item to a line, under a header row naming the columns: ${PACK_CSV_COLUMNS.join(', ')}. Only Item is needed, and
    columns can come in any order. A pack exported from a player’s My pack page imports as it is. You’ll see each line
    matched to the catalog, and choose what to do about any that aren’t in it, before anything goes in ${char.name}’s pack.
  </p>
  <form class="card-stack" method="post" action="${ctx.url(`/dm/inventory/${id}/import`)}">
    ${ctx.csrfField()}
    <label class="field">CSV file
      <input type="file" accept=".csv,.txt,text/csv,text/plain" data-csv-into="import-csv">
    </label>
    <label class="field" for="import-csv">Or paste it here</label>
    <textarea id="import-csv" name="csv" rows="5" required spellcheck="false" style="font-family:monospace"
      placeholder="${'Item,Quantity,Notes\nLongsword,1,+1\nPotion of Healing,3,'}"></textarea>
    <div><button class="btn btn-primary" type="submit">Check the items</button></div>
  </form>
</details>`;
}

/** What the catalog says about an item: its category, value and weight. */
function catalogLine(item: { category?: string; price_cp: number; weight: number }, category: string): string {
  return `${category} · ${coins(Number(item.price_cp))} · ${fmtWeight(item.weight)}`;
}

/** One line of the import, with its fields named rows[key][…]. */
function importRowView(ctx: Ctx, r: ImportRow, categories: Category[]): Html {
  const f = (name: string) => `rows[${r.key}][${name}]`;
  const idp = `imp-${r.key}`;
  const catName = (id: number) => categories.find((c) => Number(c.id) === id)?.name ?? '';
  const changed = r.item.toLowerCase() !== r.csvName.toLowerCase();
  return html`<tr class="suggest-scope import-row" id="${idp}">
  <td>
    <input type="hidden" name="${f('include')}" value="0">
    <input type="checkbox" name="${f('include')}" value="1" aria-label="Add line ${r.line}: ${r.csvName}"${r.include ? raw(' checked') : ''}>
  </td>
  <td style="min-width:240px">
    <input type="hidden" name="${f('line')}" value="${r.line}">
    <input type="hidden" name="${f('csv_name')}" value="${r.csvName}">
    <input type="hidden" name="${f('was_found')}" value="${r.found ? '1' : '0'}">
    ${itemSuggest(ctx, { id: idp, label: `Line ${r.line}`, placeholder: 'Search the catalog…', name: f('item'), value: r.item, browse: false })}
    ${changed ? html`<div class="muted small">The file says “${r.csvName}”.</div>` : ''}
    ${r.problems.length ? html`<ul class="import-problems small">${join(r.problems.map((p) => html`<li>${p}</li>`))}</ul>` : ''}
  </td>
  <td><input class="input-sm" name="${f('quantity')}" value="${r.quantity}" inputmode="numeric" aria-label="Quantity of ${r.csvName}" style="width:70px"></td>
  <td><input class="input-sm" name="${f('notes')}" value="${r.notes}" maxlength="255" aria-label="Notes on ${r.csvName}" style="width:140px"></td>
  <td style="min-width:260px">
    ${
      r.found
        ? html`<span class="status status-approved">In the catalog</span>
    <div class="muted small import-status">${catalogLine(r.found, catName(Number(r.found.category_id)))}</div>
    <input type="hidden" name="${f('category_id')}" value="${r.categoryId}">
    <input type="hidden" name="${f('weight')}" value="${r.weight}">
    <input type="hidden" name="${f('price')}" value="${r.value}">`
        : html`<span class="status status-pending">Not in the catalog</span>
    <div class="muted small import-status" aria-live="polite"></div>
    ${
      r.matches.length
        ? html`<div class="small" style="margin-top:6px">Did you mean:</div>
    <div class="chips" style="margin-top:4px">
      ${join(
        r.matches.map(
          (m) =>
            html`<button type="button" class="chip chip-sm" data-use-item="${m.name}" title="${catalogLine(m, m.category)}">${m.name}</button>`,
        ),
      )}
    </div>`
        : ''
    }
    <div class="small" style="margin-top:6px">Or add it to the catalog as:</div>
    <div class="form-row" style="gap:6px;margin-top:4px">
      <select class="input-sm" style="width:auto" name="${f('category_id')}" data-suggest-category aria-label="Category of ${r.item}">
        ${join(categories.map((c) => html`<option value="${Number(c.id)}"${Number(c.id) === r.categoryId ? raw(' selected') : ''}>${c.name}</option>`))}
      </select>
      <input class="input-sm" name="${f('weight')}" value="${r.weight}" inputmode="decimal" placeholder="lb" aria-label="Weight of one ${r.item}, in pounds" style="width:70px">
      <input class="input-sm" name="${f('price')}" value="${r.value}" placeholder="15 gp" aria-label="Value of one ${r.item}" style="width:90px">
    </div>`
    }
  </td>
</tr>`;
}

/** The import's lines, matched to the catalog, to check and fix before they go in the pack. */
export function importReviewView(ctx: Ctx, p: { char: Character; rows: ImportRow[]; categories: Category[] }): Html {
  const id = Number(p.char.id);
  const missing = p.rows.filter((r) => !r.found).length;
  const lines = p.rows.length === 1 ? '1 line' : `${p.rows.length} lines`;
  return html`<main class="main">
  <header class="page-head">
    <div>
      <h1 class="page-title">Import into ${p.char.name}’s Pack</h1>
      <a class="small" href="${ctx.url(`/dm/inventory/${id}`)}">Back to the pack</a>
    </div>
  </header>

  <p>
    ${lines} in the file.
    ${
      missing === 0
        ? 'Every item is in the catalog.'
        : html`<strong>${missing === 1 ? '1 isn’t' : `${missing} aren’t`} in the catalog.</strong> For each, pick the catalog item
    it means (from the close matches, or by searching), or leave its name as it is to add it to the catalog with the
    category, weight and value given.`
    }
    Untick any line to leave it out.
  </p>

  <form method="post" action="${ctx.url(`/dm/inventory/${id}/import/confirm`)}" class="card-stack">
    ${ctx.csrfField()}
    <div class="table-wrap">
      <table class="ledger import-table">
        <thead>
          <tr><th><span class="visually-hidden">Add</span></th><th>Item</th><th>Qty</th><th>Notes</th><th>Catalog</th></tr>
        </thead>
        <tbody>
          ${join(p.rows.map((r) => importRowView(ctx, r, p.categories)))}
        </tbody>
      </table>
    </div>
    <p class="muted small" style="margin:0">At most ${MAX_IMPORT_LINES} lines at a time. Changed a name? Check the names again to see what the catalog has.</p>
    <div class="form-row">
      <button class="btn btn-primary" type="submit" name="action" value="add">Add to ${p.char.name}’s pack</button>
      <button class="btn" type="submit" name="action" value="check" formnovalidate>Check the names again</button>
      <a class="link-btn" href="${ctx.url(`/dm/inventory/${id}`)}" style="display:inline-flex;align-items:center">Cancel</a>
    </div>
  </form>
</main>`;
}
