import type { Ctx } from '../../http/context.js';
import { attr, html, join, raw, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { namedWithNotes } from '../../lib/text.js';
import { rulesetLabel } from '../../repo/campaigns.js';
import { MAX_PRICE_PCT, RANDOM_STOCK_MAX, STOCK_NOTES_MAX, type StockRow, type Store, type StoreSummary } from '../../repo/stores.js';
import type { Category } from '../../repo/types.js';
import { categoryTag } from '../partials/common.js';
import { itemDetails, itemSuggest } from '../partials/items.js';
import type { NamedCharacter } from '../partials/pack.js';

type Old = Record<string, string | string[]>;

function oldStr(old: Old, key: string): string {
  const v = old[key];
  return typeof v === 'string' ? v : '';
}

/**
 * The checkbox that opens a store to players or hides it. It sits inside the store's details form, so it saves itself
 * when ticked or cleared, as the shelves' On sale checkbox does, and is drawn again with its label; its id gives it
 * keyboard focus back. A cleared checkbox sends no is_open, which hides the store.
 */
export function storeSwitch(ctx: Ctx, store: Pick<Store, 'id' | 'is_open'>): Html {
  const id = Number(store.id);
  return html`<label class="check" id="store-open-${id}" for="store-open-box-${id}"><input type="checkbox" id="store-open-box-${id}" name="is_open" value="1"${attr('checked', Number(store.is_open) === 1)}
    hx-post="${ctx.url(`/dm/stores/${id}/toggle`)}" hx-trigger="change" hx-include="this" hx-target="#store-open-${id}" hx-swap="outerHTML"> Open to players</label>`;
}

/** Whether a shelf line is on sale, and its sale price once it is. */
function onSaleFields(s: StockRow, u: string, label: string): Html {
  const id = Number(s.id);
  const save = html`hx-post="${u}/sale" hx-trigger="change" hx-include="closest fieldset" hx-target="closest tr" hx-swap="outerHTML"`;
  return html`<fieldset class="on-sale">
      <legend class="visually-hidden">Sale of ${label}</legend>
      <label class="check" for="os-${id}"><input type="checkbox" id="os-${id}" name="on_sale" value="1"${attr('checked', s.on_sale)}
        ${save}> On sale</label>
      ${
        s.on_sale
          ? html`<label class="visually-hidden" for="sp-${id}">Sale price of ${label}</label>
      <input class="input-sm" style="width:120px" id="sp-${id}" name="sale_price" placeholder="Sale price" value="${s.sale_price_cp === null ? '' : coins(Number(s.sale_price_cp))}"
        ${save}>`
          : ''
      }
    </fieldset>`;
}

/**
 * One shelf line, edited in place: notes, price, sale and stock save on change, and "Seen by" picks who sees it. Each save
 * redraws the row, so assets/app.js holds a second change until the first is done and makes it on the redrawn row, which
 * it finds by the control's id: everything here that saves needs one.
 */
export function stockRowView(ctx: Ctx, s: StockRow, party: NamedCharacter[], seenOpen = false): Html {
  const id = Number(s.id);
  const u = ctx.url(`/dm/stock/${id}`);
  const label = namedWithNotes(s.name, s.notes);
  // null = everyone, including characters who join later; otherwise the ids of those who see it.
  const viewers = s.viewers;
  const seenBy =
    viewers === null ? 'Everyone' : viewers.length === 0 ? 'Nobody' : party.filter((c) => viewers.includes(Number(c.id))).map((c) => c.name).join(', ');
  const save = html`hx-post="${u}" hx-trigger="change" hx-include="closest tr" hx-target="closest tr" hx-swap="outerHTML"`;
  // "Seen by" stays open while the DM ticks names: each tick redraws the row, and the checkboxes' ids keep the focus.
  return html`<tr${viewers !== null ? raw(' class="stock-restricted"') : ''}>
  <td>
    <div class="item-name">${s.name}</div>
    <label class="visually-hidden" for="nt-${id}">Notes on ${s.name}</label>
    <input class="input-sm" style="width:100%;margin-top:4px" id="nt-${id}" name="notes" maxlength="${STOCK_NOTES_MAX}" placeholder="Notes" value="${s.notes}"
      ${save}>
  </td>
  <td>${categoryTag(s.category, s.category_slug)}</td>
  <td>
    <label class="visually-hidden" for="pr-${id}">Price of ${label}</label>
    <input class="input-sm" style="width:120px" id="pr-${id}" name="price" value="${coins(Number(s.price_cp))}"
      ${save}>
    ${onSaleFields(s, u, label)}
  </td>
  <td>
    <label class="visually-hidden" for="qt-${id}">Stock of ${label}</label>
    <input class="input-sm" id="qt-${id}" name="quantity" inputmode="numeric" placeholder="∞" value="${s.quantity === null ? '' : Number(s.quantity)}"
      ${save}>
  </td>
  <td>
    <details class="inline seen-by"${attr('open', seenOpen)}>
      <summary aria-label="Who sees ${label}: ${seenBy}">${seenBy}</summary>
      <fieldset class="seen-by-list">
        <legend class="visually-hidden">Players who see ${label}</legend>
        ${join(
          party.map((c) => {
            const cid = Number(c.id);
            const vid = `sv-${id}-${cid}`;
            return html`<input type="hidden" name="viewers_shown[]" value="${cid}">
          <label class="check" for="${vid}"><input type="checkbox" id="${vid}" name="viewers[]" value="${cid}"${attr('checked', viewers === null || viewers.includes(cid))}
            hx-post="${u}/viewers" hx-trigger="change" hx-include="closest fieldset" hx-target="closest tr" hx-swap="outerHTML"> ${c.name}</label>`;
          }),
          '\n          ',
        )}
        ${party.length ? '' : html`<span class="muted small">No characters yet.</span>`}
      </fieldset>
    </details>
  </td>
  <td class="right">
    <button class="link-btn danger" id="pull-${id}" type="button" hx-post="${u}/delete" hx-target="closest tr" hx-swap="outerHTML swap:300ms">Pull from shelf</button>
  </td>
</tr>`;
}

export function stockBody(ctx: Ctx, stock: StockRow[], party: NamedCharacter[]): Html {
  return html`<tbody id="stock-body">
  ${join(stock.map((s) => stockRowView(ctx, s, party)))}
  ${stock.length ? '' : html`<tr><td colspan="6" class="empty">Empty shelves. Stock something above.</td></tr>`}
</tbody>`;
}

export interface StoresPage {
  stores: StoreSummary[];
  store: Store | null;
  stock: StockRow[];
  characters: NamedCharacter[];
  /** Who can shop here: null for everyone. */
  access: number[] | null;
  /** Each character's share of the shelf prices, for those not paying 100%. */
  pcts: Map<number, number>;
  /** The DM's other campaigns, which the store can be copied to. */
  elsewhere: { id: number; name: string; ruleset: string }[];
  ruleset: string;
  categories: Category[];
  /** Every tag in this system's catalog, for "Fill at random". */
  tags: string[];
  old: Old;
}

/** The store list, and the store being looked at: its details, who shops there and at what prices, and its shelves. */
export function storesView(ctx: Ctx, p: StoresPage): Html {
  const { store } = p;
  return html`<main class="main" style="flex-direction:row;flex-wrap:wrap;align-items:flex-start;gap:28px">
  <section class="card-stack" style="flex:1 1 260px" aria-labelledby="list-h">
    <h1 id="list-h" class="page-title" style="font-size:48px">Stores</h1>
    <nav class="card-stack" aria-label="Stores">
      ${join(
        p.stores.map(
          (s) => html`<a class="pill" style="flex-direction:column;align-items:flex-start;padding:10px 16px"
         href="${ctx.url(`/dm/stores/${Number(s.id)}`)}"${store && Number(s.id) === Number(store.id) ? raw(' aria-current="page"') : ''}>
        <span style="font-size:21px">${s.name}</span>
        <span class="small" style="opacity:.85">${(s.kind as string) || 'Shop'} · ${Number(s.stock_count)} items · ${Number(s.is_open) ? 'Open' : 'Hidden'}</span>
      </a>`,
        ),
      )}
    </nav>
    <form class="card card-dashed card-stack" method="post" action="${ctx.url('/dm/stores')}">
      ${ctx.csrfField()}
      <input type="hidden" name="from" value="${store ? Number(store.id) : ''}">
      <label class="field">New store name <input name="name" required maxlength="100" placeholder="The Rusty Anvil" value="${oldStr(p.old, 'name')}"></label>
      <label class="field">Kind of shop <input name="kind" maxlength="100" placeholder="Smithy" value="${oldStr(p.old, 'kind')}"></label>
      <button class="btn btn-ghost" type="submit">+ Open a new store</button>
    </form>
  </section>

  ${store ? storeDetail(ctx, p, store) : html`<section class="card empty" style="flex:999 1 560px">No stores yet. Name your first one to start stocking shelves.</section>`}
</main>`;
}

/**
 * One store. In "Who can shop here", each character's share of the shelf prices: 100% is the price on the shelf, 120% a
 * fifth more, 90% a tenth off; players only see what they pay. On the stock form, typing Notes for a spell scroll
 * suggests the spells a scroll of its level can hold, and picking an item shows what the catalog says about it, from
 * which app.js fills in Price, Weight and Category.
 */
function storeDetail(ctx: Ctx, p: StoresPage, store: Store): Html {
  const id = Number(store.id);
  const system = rulesetLabel(p.ruleset);
  return html`<section class="card-stack" style="flex:999 1 560px;min-width:0;gap:20px" aria-labelledby="store-h">
    <form class="card card-stack" hx-post="${ctx.url(`/dm/stores/${id}`)}">
      <div class="row-between" style="flex-wrap:wrap">
        <h2 id="store-h" class="page-title" style="font-size:44px">${store.name}</h2>
        ${storeSwitch(ctx, store)}
      </div>
      <div class="form-row">
        <label class="field mid">Name <input name="name" value="${store.name}" maxlength="100" required></label>
        <label class="field mid">Kind of shop <input name="kind" value="${store.kind}" maxlength="100"></label>
      </div>
      <div class="form-row" style="align-items:stretch">
        <label class="field grow">Shopkeeper’s note to players
          <textarea name="blurb" rows="2" maxlength="1000">${store.blurb}</textarea>
        </label>
        <fieldset class="box mid shop-access">
          <legend>Who can shop here</legend>
          ${p.characters.length ? html`<div class="pct-hint muted small" aria-hidden="true">pays, % of shelf price</div>` : ''}
          ${join(
            p.characters.map((c) => {
              const cid = Number(c.id);
              const pct = p.pcts.get(cid) ?? 100;
              // Names shown, so a character who joins while this page is open keeps their place (see postedPartyChoice()).
              return html`<div class="access-row">
              <input type="hidden" name="access_shown[]" value="${cid}">
              <label class="check"><input type="checkbox" name="access[]" value="${cid}"${attr('checked', p.access === null || p.access.includes(cid))}> ${c.name}</label>
              <span class="pct-field">
                <label class="visually-hidden" for="pct-${cid}">Prices for ${c.name}, as a percentage</label>
                <input class="input-sm${pct !== 100 ? ' pct-biased' : ''}" style="width:72px" id="pct-${cid}" name="pct[${cid}]"
                  type="number" min="0" max="${MAX_PRICE_PCT}" step="1" inputmode="numeric" value="${pct}">%
              </span>
            </div>`;
            }),
          )}
          ${p.characters.length ? '' : html`<span class="muted small">No characters yet.</span>`}
        </fieldset>
      </div>
      <div class="actions">
        <button class="btn btn-dark" type="submit">Save details</button>
        <button class="link-btn danger" type="button" hx-post="${ctx.url(`/dm/stores/${id}/delete`)}"
          hx-confirm="Close ${store.name} for good? Its shelves and any carts here will be removed.">Delete store</button>
      </div>
    </form>

    ${
      p.elsewhere.length
        ? html`<form class="card card-dashed form-row" method="post" action="${ctx.url(`/dm/stores/${id}/copy`)}">
        ${ctx.csrfField()}
        <label class="field mid">Copy to campaign
          <select name="campaign_id">
            ${join(
              p.elsewhere.map(
                (c) =>
                  html`<option value="${Number(c.id)}">${c.name} (${rulesetLabel(c.ruleset)}${c.ruleset === p.ruleset ? ', shelves too' : ', empty shelves'})</option>`,
              ),
            )}
          </select>
        </label>
        <p class="small muted grow" style="margin:0">This store stays as it is. The copy starts hidden. A campaign playing ${system} gets these shelves too, with the same prices, sales and stock; one playing another system gets the name, kind and note with empty shelves.</p>
        <button class="btn btn-ghost" type="submit">Copy store</button>
      </form>`
        : ''
    }

    <form id="stock-form" class="card card-dashed form-row"
          hx-post="${ctx.url(`/dm/stores/${id}/stock`)}" hx-target="#stock-body" hx-swap="outerHTML">
      ${itemSuggest(ctx, { id: 'stock-item', label: 'Stock an item', hint: '(new names are added to the catalog)', placeholder: 'Search the catalog…' })}
      <div class="field mid suggest">
        <label for="stock-notes-input">Notes</label>
        <input id="stock-notes-input" name="notes" maxlength="${STOCK_NOTES_MAX}" autocomplete="off" placeholder="optional, e.g. Magic Missile"
               role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="stock-notes-suggest"
               hx-get="${ctx.url('/dm/stock/spells')}" hx-include="#stock-item-input" hx-trigger="input changed delay:250ms, qm-refresh delay:250ms"
               hx-sync="this:replace" hx-target="#stock-notes-suggest" hx-swap="innerHTML">
        <ul id="stock-notes-suggest" class="suggest-list" role="listbox" aria-label="Spells" hidden></ul>
      </div>
      <label class="field tiny">Price <input name="price" placeholder="catalog"></label>
      <label class="field tiny">In stock <input name="quantity" placeholder="∞"></label>
      <label class="field mid">Category
        <select name="category_id">
          ${join(p.categories.map((cat) => html`<option value="${Number(cat.id)}">${cat.name}</option>`))}
        </select>
      </label>
      <label class="field tiny">Weight <input name="weight" type="number" min="0" step="0.01" value="0"></label>
      <div id="stock-item-details" class="field item-details" style="flex:1 1 100%"
           hx-get="${ctx.url('/dm/catalog/details')}" hx-include="#stock-item-input" hx-vals='{"for": "stock-item"}'
           hx-trigger="qm-item-changed from:#stock-item-input, input changed delay:300ms from:#stock-item-input" hx-sync="this:replace" hx-target="this" hx-swap="innerHTML">
        ${itemDetails('stock-item', null, '')}
      </div>
      <button class="btn btn-primary" type="submit">Add to shelf</button>
    </form>

    <form id="random-stock-form" class="card card-dashed form-row" aria-labelledby="random-stock-h"
          hx-post="${ctx.url(`/dm/stores/${id}/stock/random`)}" hx-target="#stock-body" hx-swap="outerHTML">
      <p id="random-stock-h" class="field" style="flex:1 1 100%;margin:0"><strong>Fill at random</strong>
        <span class="muted small">Picks catalog items this store doesn’t stock yet, at their catalog prices.</span></p>
      <label class="field mid">Type
        <select name="category_id">
          <option value="">Any (but services)</option>
          ${join(p.categories.map((cat) => html`<option value="${Number(cat.id)}">${cat.name}</option>`))}
        </select>
      </label>
      ${
        p.tags.length
          ? html`<label class="field mid">Tag
        <select name="tag">
          <option value="">Any tag</option>
          ${join(p.tags.map((tag) => html`<option value="${tag}">${tag}</option>`))}
        </select>
      </label>`
          : ''
      }
      <label class="field tiny">Cost from <input name="min_price" placeholder="0 gp"></label>
      <label class="field tiny">Cost up to <input name="max_price" placeholder="any"></label>
      <label class="field tiny">How many <input name="count" type="number" min="1" max="${RANDOM_STOCK_MAX}" step="1" value="5" required></label>
      <label class="field tiny">In stock, each <input name="quantity" placeholder="∞"></label>
      <button class="btn btn-ghost" type="submit">Fill shelves</button>
    </form>

    <p class="muted small" style="margin:0">Tick “On sale” to show something first in the shop. Give it a sale price too, or leave that blank to feature it at its usual price.</p>
    <div class="table-wrap">
      <table class="ledger">
        <caption>On the shelves</caption>
        <thead><tr><th>Item</th><th>Category</th><th>Price</th><th>In stock <span class="small">(blank = ∞)</span></th><th>Seen by</th><th class="right">Actions</th></tr></thead>
        ${stockBody(ctx, p.stock, p.characters)}
      </table>
    </div>
  </section>`;
}
