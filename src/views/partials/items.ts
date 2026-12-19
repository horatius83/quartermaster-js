// The item-name field with catalog suggestions, what the catalog says about the item picked, and the DM's give form.

import type { Ctx } from '../../http/context.js';
import { attr, html, join, raw, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { fmtDecimal2, fmtWeight } from '../../lib/text.js';
import type { SuggestRow } from '../../repo/catalog.js';
import type { Category, Item } from '../../repo/types.js';

/**
 * Item-name field with catalog suggestions, for the give and stock forms. Typing searches the whole catalog; the ▾
 * button lists the category chosen in the form's Category field, A–Z. A list drawn by assets/app.js rather than a
 * <datalist>: mobile browsers don't redraw a datalist whose options arrive after the keystroke, so suggestions loaded
 * from the server never showed up there.
 */
export function itemSuggest(
  ctx: Ctx,
  opts: { id: string; label: string; placeholder: string; hint?: string; name?: string; value?: string; browse?: boolean; required?: boolean },
): Html {
  const { id, label, placeholder, hint = '', name = 'item', value = '', browse = true, required = true } = opts;
  return html`<div class="field grow suggest">
  <label for="${id}-input">${label}${hint !== '' ? html` <span class="small">${hint}</span>` : ''}</label>
  <div class="suggest-control">
    <input id="${id}-input" name="${name}"${attr('required', required)} maxlength="150" autocomplete="off" placeholder="${placeholder}"${value !== '' ? html` value="${value}"` : ''}
           role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-suggest"
           hx-get="${ctx.url('/dm/catalog/suggest')}" hx-trigger="input delay:250ms"
           hx-sync="this:replace" hx-target="#${id}-suggest" hx-swap="innerHTML">
    ${
      browse
        ? html`<button type="button" class="suggest-toggle" aria-label="Browse the catalog by category"
            aria-controls="${id}-suggest" aria-expanded="false" hx-sync="this:replace">▾</button>`
        : ''
    }
  </div>
  <ul id="${id}-suggest" class="suggest-list" role="listbox" aria-label="Catalog items" hidden></ul>
</div>`;
}

/**
 * Options for the suggestion list: head (when browsing a category) above the rows, and "Show more…" when more says
 * where the next batch starts.
 */
export function suggestOptions(rows: SuggestRow[], opts: { head?: string; more?: { offset: number; category: string } } = {}): Html {
  const { head, more } = opts;
  return html`${head !== undefined ? html`<li class="suggest-head" role="presentation">${head} <span class="suggest-hint">Change Category to browse another.</span></li>` : ''}${join(
    rows.map(
      (r) =>
        html`<li role="option" class="suggest-opt" aria-selected="false" data-value="${r.name}" data-category-id="${Number(r.category_id)}"><span class="suggest-name">${r.name}</span><span class="suggest-meta">${`${r.category} · ${coins(Number(r.price_cp))} · ${fmtWeight(r.weight)}`}</span></li>`,
    ),
  )}${
    // An option so the arrow keys reach it; its label says what choosing it does, not that it's an item.
    more
      ? html`<li role="option" class="suggest-opt suggest-more" aria-selected="false" data-more="${more.offset}" aria-label="${'Show more ' + more.category + ' items'}">Show more…</li>`
      : ''
  }`;
}

/**
 * What the catalog says about the item typed or picked on the give or stock form, read-only: its description, plus its
 * price, weight and category as data-* attributes, which assets/app.js copies into the form's fields. Drawn inside the
 * form's details box, which fetches it again from /dm/catalog/details whenever the item changes.
 *
 * @param id   prefix of the item field's ids, as in itemSuggest(): give-item or stock-item
 * @param item the catalog item, or null if the name isn't in the catalog (or nothing is typed)
 * @param name what was typed
 */
export function itemDetails(id: string, item: Item | null, name: string): Html {
  let placeholder: string;
  let data: Html;
  if (item) {
    placeholder = `The catalog has no description of ${item.name}.`;
    data = html` data-found="1" data-name="${item.name}" data-price="${coins(Number(item.price_cp))}" data-weight="${fmtDecimal2(item.weight)}" data-category-id="${Number(item.category_id)}"`;
  } else {
    placeholder =
      name === ''
        ? 'Pick an item to read its description.'
        : id === 'give-item'
          ? // The give form adds to a pack or to the party stash, so this says neither.
            'Not in the catalog yet. Adding it puts it in this campaign’s catalog too, with this category, weight and value.'
          : 'Not in the catalog yet. Stocking it adds it to this campaign’s catalog, with this category, weight and price.';
    data = raw(' data-found="0"');
  }
  return html`<label for="${id}-description">Description <span class="small">(from the catalog)</span></label>
<textarea id="${id}-description" rows="3" readonly placeholder="${placeholder}"${data}>${item?.description ?? ''}</textarea>`;
}

/**
 * The DM's form for giving an item to a pack or the party stash; the give handlers' postedGive() reads it. As on the
 * stock form, the details box shows what the catalog says about the item, and app.js fills in Value, Weight and
 * Category from it. The answer replaces the page's #inv-body rows, or with `reloads` the handler redirects, for a page
 * without them: htmx won't send a form whose target isn't on the page.
 */
export function giveForm(
  ctx: Ctx,
  opts: { title: string; action: string; placeholder: string; button: string; categories: Category[]; reloads?: boolean },
): Html {
  const { title, action, placeholder, button, categories, reloads = false } = opts;
  return html`<section class="card card-dashed card-stack" aria-labelledby="give-h">
  <h2 id="give-h" class="section-title" style="font-size:28px">${title}</h2>
  <p class="muted small" style="margin:-6px 0 0">Weight and value come from the catalog. Change them for an item it has and they change for this campaign, everywhere the item is.</p>
  <form id="give-form" class="form-row" hx-post="${action}" ${raw(reloads ? 'hx-target="this" hx-swap="none"' : 'hx-target="#inv-body" hx-swap="outerHTML"')}>
    ${itemSuggest(ctx, { id: 'give-item', label: 'Item', placeholder })}
    <label class="field mid">Category
      <select name="category_id">
        ${join(categories.map((cat) => html`<option value="${Number(cat.id)}">${cat.name}</option>`))}
      </select>
    </label>
    <label class="field tiny">Qty
      <input name="quantity" type="number" min="1" value="1">
    </label>
    <label class="field tiny">Weight (lb)
      <input name="weight" type="number" min="0" step="0.01" value="0">
    </label>
    <label class="field tiny">Value
      <input name="price" placeholder="15 gp">
    </label>
    <label class="field mid">Notes
      <input name="notes" maxlength="255" placeholder="+1, attuned…">
    </label>
    <div id="give-item-details" class="field item-details" style="flex:1 1 100%"
         hx-get="${ctx.url('/dm/catalog/details')}" hx-include="#give-item-input" hx-vals='{"for": "give-item"}'
         hx-trigger="qm-item-changed from:#give-item-input, input delay:300ms from:#give-item-input" hx-sync="this:replace" hx-target="this" hx-swap="innerHTML">
      ${itemDetails('give-item', null, '')}
    </div>
    <button class="btn btn-primary" type="submit">${button}</button>
  </form>
</section>`;
}
