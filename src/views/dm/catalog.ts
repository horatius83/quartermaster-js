import type { Ctx } from '../../http/context.js';
import { attr, html, join, raw, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { fmtDecimal2, mergeTags } from '../../lib/text.js';
import type { CatalogItem, CatalogPage } from '../../repo/catalog.js';
import type { Category } from '../../repo/types.js';
import { catalogImportForm } from './catalog-import.js';

/** The fields and buttons of the catalog's rows and its page buttons, locked while the table redraws. */
export const CATALOG_ROW_FIELDS = '#catalog-body input, #catalog-body textarea, #catalog-body select, #catalog-body button, #catalog-pager button';

/** The filters a request sends so its redraw matches the page. Changing a filter or page sends only these. */
export const CATALOG_FILTERS = '[name=q], #cat-filter, #tag-filter';

/** What a save sends, so its redraw also stays on the page being looked at. */
export const CATALOG_SAVE_INCLUDES = CATALOG_FILTERS + ', #catalog-page';

/** One item, edited in place: every field saves on change, sending the filters so the redraw matches the page. */
export function catalogRow(ctx: Ctx, i: CatalogItem, categories: Category[]): Html {
  const id = Number(i.id);
  const u = ctx.url(`/dm/catalog/${id}`);
  const attrs = html`hx-post="${u}" hx-trigger="change" hx-include="#cr-${id}, ${CATALOG_SAVE_INCLUDES}" hx-target="closest tr" hx-swap="outerHTML" hx-disable="#cr-${id} input, #cr-${id} textarea, #cr-${id} select"`;
  const uses = Number(i.uses);
  // A template item (the SRD's, shared by every campaign of the system) keeps its name and category; its price, weight
  // and description can be this campaign's own, with the template's shown under them.
  const template = Number(i.owner_campaign_id) === 0;
  const differs = {
    weight: template && Math.round(Number(i.weight) * 100) !== Math.round(Number(i.base_weight) * 100),
    price: template && Number(i.price_cp) !== Number(i.base_price_cp),
    description: template && (i.description ?? '') !== (i.base_description ?? ''),
    tags: template && i.tags.join(',') !== i.base_tags.join(','),
  };
  const was = (shown: string) => html`<span class="small muted" style="display:block">Catalog: ${shown}</span>`;
  return html`<tr id="cr-${id}">
  <td>
    <label class="visually-hidden" for="cn-${id}">Name</label>
    <input class="input-sm" style="width:100%;min-width:160px" id="cn-${id}" name="name" value="${i.name}" maxlength="150"${attr('readonly', template)}${
      template ? raw(' title="From the catalog every campaign starts from, so its name stays."') : ''
    } ${attrs}>
    ${template ? html`<span class="small muted" style="display:block">${Number(i.customized) ? 'Changed for this campaign' : 'From the catalog'}</span>` : html`<span class="small muted" style="display:block">This campaign’s own</span>`}
  </td>
  <td>
    <label class="visually-hidden" for="cd-${id}">Description</label>
    <textarea class="input-sm" style="display:block;width:100%;min-width:140px;resize:vertical" id="cd-${id}" name="description" rows="2" maxlength="1000" ${attrs}>${i.description ?? ''}</textarea>
    ${differs.description ? was(i.base_description ? 'its own description' : 'no description') : ''}
    <label class="visually-hidden" for="ct-${id}">Tags</label>
    <input class="input-sm" style="display:block;width:100%;margin-top:4px" id="ct-${id}" name="tags" value="${i.tags.join(', ')}" maxlength="255" placeholder="Tags, separated by commas" ${attrs}>
    ${differs.tags ? was(i.base_tags.length ? i.base_tags.join(', ') : 'no tags') : ''}
  </td>
  <td>
    <label class="visually-hidden" for="cc-${id}">Category</label>
    <select class="input-sm" style="width:auto" id="cc-${id}" name="category_id"${attr('disabled', template)} ${attrs}>
      ${join(categories.map((c) => html`<option value="${Number(c.id)}"${attr('selected', Number(c.id) === Number(i.category_id))}>${c.name}</option>`))}
    </select>
  </td>
  <td>
    <label class="visually-hidden" for="cw-${id}">Weight</label>
    <input class="input-sm" id="cw-${id}" name="weight" type="number" min="0" step="0.01" value="${String(Number(i.weight))}" ${attrs}>
    ${differs.weight ? was(`${fmtDecimal2(i.base_weight)} lb`) : ''}
  </td>
  <td>
    <label class="visually-hidden" for="cp-${id}">Price</label>
    <input class="input-sm" style="width:120px" id="cp-${id}" name="price" value="${coins(Number(i.price_cp))}" ${attrs}>
    ${differs.price ? was(coins(Number(i.base_price_cp))) : ''}
  </td>
  <td class="muted">${uses || '—'}</td>
  <td class="right">
    ${
      // The id lets assets/app.js find this button again if saving this row replaces it while the delete waits.
      template
        ? Number(i.customized)
          ? html`<button class="link-btn" id="creset-${id}" type="button" hx-post="${u}/reset" hx-include="${CATALOG_SAVE_INCLUDES}" hx-target="closest tr" hx-swap="outerHTML" hx-disable="#cr-${id} input, #cr-${id} textarea, #cr-${id} select, #cr-${id} button">Reset</button>`
          : ''
        : uses === 0
          ? html`<button class="link-btn danger" id="cdel-${id}" type="button" hx-post="${u}/delete" hx-include="${CATALOG_SAVE_INCLUDES}" hx-target="#catalog-body" hx-swap="outerHTML" hx-disable="${CATALOG_ROW_FIELDS}">Delete</button>`
          : ''
    }
  </td>
</tr>`;
}

/**
 * The page buttons and where they are. They sit outside #catalog-body because assets/app.js counts requests from
 * inside it as row saves, and a page change has to wait for those rather than be one; and outside the table's
 * scrolling box, so they stay in view when the table is wider than the screen. Always drawn, even empty, so a redraw's
 * out-of-band swap has a target; a full page leaves out hx-swap-oob, or htmx would lift it out of the page.
 * #catalog-page tells saves which page to redraw. Filters don't send it, so changing one goes back to page 1.
 */
export function catalogPager(ctx: Ctx, c: CatalogPage, oob: boolean): Html {
  // The ids let assets/app.js find a button again when a row save's redraw replaces the pager while a page change waits.
  const button = (id: string, to: number, label: string, enabled: boolean) =>
    html`<button class="btn" id="${id}" type="button"${attr('disabled', !enabled)} hx-get="${ctx.url('/dm/catalog')}" hx-vals='{"page": ${to}}' hx-include="${CATALOG_FILTERS}" hx-target="#catalog-body" hx-swap="outerHTML show:top showTarget:.table-wrap" hx-push-url="true" hx-disable="${CATALOG_ROW_FIELDS}">${label}</button>`;
  return html`<div id="catalog-pager"${oob ? raw(' hx-swap-oob="true"') : ''}>
  ${
    c.pages > 1
      ? html`<nav class="row-between" aria-label="Catalog pages">
    <input type="hidden" id="catalog-page" name="page" value="${c.page}">
    ${button('catalog-prev', c.page - 1, 'Previous', c.page > 1)}
    <span class="muted" aria-live="polite">Showing ${c.first}–${c.first + c.items.length - 1} of ${c.total} · page ${c.page} of ${c.pages}</span>
    ${button('catalog-next', c.page + 1, 'Next', c.page < c.pages)}
  </nav>`
      : ''
  }
</div>`;
}

/** The table's rows; a redraw (oob) brings the pager along, after the tbody, or the HTML parser drops the tbody. */
export function catalogBody(ctx: Ctx, c: CatalogPage, categories: Category[], oob: boolean): Html {
  return html`<tbody id="catalog-body">
  ${join(c.items.map((i) => catalogRow(ctx, i, categories)))}
  ${c.items.length ? '' : html`<tr><td colspan="7" class="empty">No items match.</td></tr>`}
</tbody>
${oob ? catalogPager(ctx, c, true) : ''}`;
}

/**
 * The tag chips. A tag being filtered by stays listed after its last item loses it, so it can still be unticked;
 * unticking it fetches the filter again, which drops it.
 */
export function catalogTagFilter(ctx: Ctx, inUse: string[], selected: string[]): Html {
  const options = mergeTags(inUse, selected);
  const u = ctx.url('/dm/catalog');
  return html`<div id="tag-filter" style="flex:1 1 100%" hx-get="${u}" hx-trigger="qm-tags-changed from:document, change[target.dataset.unused&&!target.checked]" hx-target="this" hx-swap="outerHTML" hx-include="this">
  ${
    options.length
      ? html`<div class="chips" role="group" aria-label="Filter by tag" hx-get="${u}" hx-trigger="change" hx-target="#catalog-body" hx-swap="outerHTML" hx-include="#tag-filter, [name=q], #cat-filter" hx-push-url="true" hx-disable="${CATALOG_ROW_FIELDS}">
    ${join(
      options.map(
        (tag) =>
          html`<label class="chip"><input class="visually-hidden" type="checkbox" name="tag[]" value="${tag}"${attr('checked', selected.includes(tag))}${inUse.includes(tag) ? '' : raw(' data-unused="1"')}>${tag}</label>`,
      ),
      '\n    ',
    )}
  </div>`
      : ''
  }
</div>`;
}

export interface CatalogView {
  /** The campaign's id. */
  campaign: number;
  catalog: CatalogPage;
  search: string;
  cat: string;
  tags: string[];
  inUse: string[];
  categories: Category[];
  system: string;
  /** Whether to say the system's SRD gear isn't loaded yet, and whether there's an admin to load it: null when it's there (or can't be). */
  srdMissing: { adminExists: boolean } | null;
}

/**
 * The item catalog. A row posts all its fields whenever one changes, so a row showing old values would save them over
 * newer ones. To keep rows current: Back fetches the page again (htmx keeps no snapshots), rows lock while
 * the table redraws (hx-disable, here and on each row while it saves), and redraws wait for saves (assets/app.js).
 */
export function catalogView(ctx: Ctx, p: CatalogView): Html {
  const lockRows = html`hx-disable="${CATALOG_ROW_FIELDS}"`;
  const catOptions = (selected: string | null, value: (c: Category) => string | number) =>
    join(p.categories.map((c) => html`<option value="${value(c)}"${attr('selected', selected !== null && selected === c.slug)}>${c.name}</option>`));
  return html`<main class="main">
  <header>
    <h1 class="page-title">Item catalog</h1>
    <p class="muted" style="margin:6px 0 0;max-width:640px">Every item that can sit in a pack or on a shelf in this campaign. The ${p.system} catalog every campaign starts from is a template: change an item’s price, weight or description here and only this campaign sees it, and Reset puts it back. Items you add, here or by typing a new name into the give or stock forms, are this campaign’s own.</p>
  </header>
${
  p.srdMissing
    ? html`
  <p class="muted" style="margin:0">The ${p.system} SRD weapons, armor and gear aren’t in this catalog yet. ${
    p.srdMissing.adminExists
      ? 'The admin can load them from their dashboard.'
      : html`An admin can load them from their dashboard, once there is one: <a href="${ctx.url('/dm/admin-account')}">create the admin account</a>.`
  }</p>
`
    : ''
}
  <form id="catalog-form" class="card card-dashed form-row" hx-post="${ctx.url('/dm/catalog')}" hx-target="#catalog-body" hx-swap="outerHTML" hx-include="${CATALOG_SAVE_INCLUDES}" ${lockRows}>
    <label class="field grow">New item <input name="name" required maxlength="150" placeholder="Bag of Holding"></label>
    <label class="field mid">Category
      <select name="category_id">${catOptions(null, (c) => Number(c.id))}</select>
    </label>
    <label class="field tiny">Weight (lb) <input name="weight" type="number" min="0" step="0.01" value="0"></label>
    <label class="field tiny">Price <input name="price" placeholder="15 gp"></label>
    <label class="field" style="flex:1 1 100%">Description <textarea name="description" rows="2" maxlength="1000" placeholder="Holds far more than it should."></textarea></label>
    <label class="field" style="flex:1 1 100%">Tags, separated by commas. Players see these in shops. <input name="tags" maxlength="255" placeholder="simple, ranged"></label>
    <button class="btn btn-primary" type="submit">Add item</button>
  </form>

  ${catalogImportForm(ctx, p.campaign)}

  <div class="form-row" role="search">
    <label class="field grow">Search
      <input type="search" name="q" value="${p.search}" placeholder="Type to filter…"
        hx-get="${ctx.url('/dm/catalog')}" hx-trigger="input delay:300ms, search" hx-target="#catalog-body" hx-swap="outerHTML" hx-include="#cat-filter, #tag-filter" hx-push-url="true" ${lockRows}>
    </label>
    <label class="field mid">Category
      <select id="cat-filter" name="cat" hx-get="${ctx.url('/dm/catalog')}" hx-trigger="change" hx-target="#catalog-body" hx-swap="outerHTML" hx-include="[name=q], #tag-filter" hx-push-url="true" ${lockRows}>
        <option value="">All categories</option>
        ${catOptions(p.cat, (c) => c.slug)}
      </select>
    </label>
    ${catalogTagFilter(ctx, p.inUse, p.tags)}
  </div>

  <div class="table-wrap">
    <table class="ledger">
      <thead><tr><th>Name</th><th>Description and tags <span class="small">(players see tags)</span></th><th>Category</th><th>Weight (lb)</th><th>Base price</th><th>In use</th><th class="right">Actions</th></tr></thead>
      ${catalogBody(ctx, p.catalog, p.categories, false)}
    </table>
  </div>
  ${catalogPager(ctx, p.catalog, false)}
</main>`;
}
