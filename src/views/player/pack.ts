// The player's own pack: their stacks (to use up, offer for sale, hand to another player, or put in the party stash),
// the party stash, their offers to sell and their orders. Its forms are plain (boosted) forms, so each action redraws
// the whole page, except − / +, which redraw only their row.

import type { Ctx } from '../../http/context.js';
import { html, join, raw, type Html } from '../../lib/html.js';
import { coinParts, coins, numberFormat } from '../../lib/money.js';
import { fmtWeight } from '../../lib/text.js';
import type { CartDetail } from '../../repo/carts.js';
import { bundleOf, type PackSort, type PinnedStackRow, type SortDir, type StackRow } from '../../repo/inventory.js';
import type { SaleRow } from '../../repo/sales.js';
import type { Character } from '../../repo/types.js';
import { categoryTag, stepper } from '../partials/common.js';
import { carriedTotal, type NamedCharacter } from '../partials/pack.js';

/** A stack in the pack, with how many of it aren't on offer to sell. */
export type PackStack = PinnedStackRow & { sellable: number };

export interface PackView {
  char: Character;
  rows: PackStack[];
  /** How the pack is sorted, and which way; pinned stacks come first whichever it is. */
  sort: PackSort;
  dir: SortDir;
  carried: number;
  orders: CartDetail[];
  offers: SaleRow[];
  sold: SaleRow[];
  shared: boolean;
  /** The other players in the party, who a stack can be handed to. */
  others: NamedCharacter[];
  coin: number;
  stash: StackRow[];
}

const SALE_LABELS: Record<string, string> = { pending: 'Waiting on DM', countered: 'Counter-offer', sold: 'Sold', rejected: 'Rejected', declined: 'You declined' };
const ORDER_LABELS: Record<string, string> = { submitted: 'Waiting on DM', approved: 'Approved', declined: 'Declined' };

/** What each way of sorting puts first, for screen readers. */
const SORT_WORDS: Record<PackSort, Record<SortDir, string>> = {
  name: { asc: 'A to Z', desc: 'Z to A' },
  category: { asc: 'in catalog order', desc: 'in reverse catalog order' },
  weight: { asc: 'lightest first', desc: 'heaviest first' },
};

/** A push pin (decorative), filled in when pinned. */
function iconPin(filled: boolean): Html {
  return raw(
    '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"' +
      ` stroke-linejoin="round" fill="${filled ? 'currentColor' : 'none'}"><path d="M9 3h6M10 3v6l-3 4h10l-3-4V3z"/><path d="M12 13v8"/></svg>`,
  );
}

/** The button that pins a stack to the top of the pack, or unpins it. */
function pinButton(ctx: Ctx, r: PackStack): Html {
  const pinned = Number(r.pinned) === 1;
  return html`<form class="pin-form" method="post" action="${ctx.url(`/pack/${Number(r.id)}/pin`)}">
                  ${ctx.csrfField()}<input type="hidden" name="pinned" value="${pinned ? 0 : 1}">
                  <button class="pin-btn" type="submit" aria-pressed="${pinned ? 'true' : 'false'}" aria-label="Pin ${r.name} to the top" title="${pinned ? 'Unpin' : 'Pin to the top'}">${iconPin(pinned)}</button>
                </form>`;
}

/** An item's name, notes and description, as the pack and stash tables show them, with a pin button in the pack. */
function itemCell(r: StackRow, pin: Html | '' = ''): Html {
  const name = html`<div class="item-name">${r.name}</div>`;
  return html`<td>${pin !== '' ? html`<div class="item-line">${pin}${name}</div>` : name}${r.notes !== '' ? html`<div class="muted small">${r.notes}</div>` : ''}
                ${
                  (r.description ?? '') !== ''
                    ? html`<details class="item-desc">
                    <summary>About the ${r.name}</summary>
                    <p>${r.description}</p>
                  </details>`
                    : ''
                }
              </td>`;
}

/**
 * How many a stack holds, with − and + to use some or put some back, down to what's on offer to sell. Bundles of
 * ammunition ("Arrows (20)") go in a pack as their single pieces, but one put there before that has a button to unpack
 * them instead: − on it would use up all 20. Once − has used up the stack, + names
 * the item, as its row is gone; the stepper's key is the item, so taps carry over to the row that comes back.
 */
function qtyCell(ctx: Ctx, r: PackStack): Html {
  const id = Number(r.id);
  const qty = Number(r.quantity);
  const bundle = bundleOf(r);
  if (bundle) {
    return html`<td><div class="stepper"><output>${qty}</output>
                ${
                  Number(r.sellable) > 0
                    ? html`<form method="post" action="${ctx.url(`/pack/${id}/unpack`)}">
                  ${ctx.csrfField()}
                  <button class="link-btn" type="submit" aria-label="Unpack ${r.name} into single ${bundle.single}">Unpack</button>
                </form>`
                    : ''
                }</div></td>`;
  }
  return html`<td>${stepper({
    key: `pack-${Number(r.item_id)}-${r.notes}`,
    url: ctx.url(qty > 0 ? `/pack/${id}/qty` : '/pack/put-back'),
    vals: qty > 0 ? {} : { item_id: Number(r.item_id), notes: r.notes },
    target: 'tr',
    count: qty,
    min: qty - Number(r.sellable),
    labels: [`Use one ${r.name}`, `Put back one ${r.name}`],
  })}</td>`;
}

/** A stack in the pack. One − has just used up is drawn once more with a quantity of 0, until the page is next loaded. */
export function packRow(ctx: Ctx, r: PackStack, shared: boolean, others: NamedCharacter[]): Html {
  const id = Number(r.id);
  const sid = `sell-${id}`;
  const sellable = Number(r.sellable);
  // The id lets assets/app.js keep the description open when − / + draw the row again.
  return html`<tr id="pack-row-${id}"${Number(r.pinned) === 1 ? raw(' class="pinned"') : ''}>
              ${itemCell(r, Number(r.quantity) > 0 ? pinButton(ctx, r) : '')}
              <td>${categoryTag(r.category, r.category_slug)}</td>
              ${qtyCell(ctx, r)}
              <td class="nowrap">${fmtWeight(Number(r.weight) * Number(r.quantity))}</td>
              <td class="right">
                ${
                  sellable > 0
                    ? html`<details class="inline sell-details">
                    <summary aria-label="Sell ${r.name}">Sell…</summary>
                    <form class="sell-form card-stack" method="post" action="${ctx.url(`/pack/${id}/sell`)}">
                      ${ctx.csrfField()}
                      <div class="form-row">
                        <label class="field tiny" for="${sid}-qty">How many
                          <input id="${sid}-qty" name="quantity" type="number" min="1" max="${sellable}" value="${sellable}" required>
                        </label>
                        <label class="field mid" for="${sid}-price">Asking price, for all
                          <input id="${sid}-price" name="price" maxlength="40" placeholder="e.g. 8 gp" required>
                        </label>
                      </div>
                      ${Number(r.price_cp) > 0 ? html`<p class="muted small" style="margin:0">The catalog prices it at ${coins(Number(r.price_cp))} each.</p>` : ''}
                      <label class="field" for="${sid}-note">Note to the DM (optional)
                        <input id="${sid}-note" name="player_note" maxlength="500" placeholder="Who are you selling to?">
                      </label>
                      <button class="btn btn-primary" type="submit">Offer to the DM</button>
                    </form>
                  </details>
                  ${
                    others.length
                      ? html`<details class="inline sell-details">
                      <summary aria-label="Give ${r.name} to another player">Give…</summary>
                      <form class="sell-form card-stack" method="post" action="${ctx.url(`/pack/${id}/give`)}">
                        ${ctx.csrfField()}
                        <div class="form-row">
                          <label class="field tiny" for="${sid}-give-qty">How many
                            <input id="${sid}-give-qty" name="quantity" type="number" min="1" max="${sellable}" value="${sellable}" required>
                          </label>
                          <label class="field mid" for="${sid}-give-to">To
                            <select id="${sid}-give-to" name="to" required>
                              <option value="">Choose…</option>
                              ${join(others.map((c) => html`<option value="${Number(c.id)}">${c.name}</option>`))}
                            </select>
                          </label>
                        </div>
                        <button class="btn btn-primary" type="submit">Give</button>
                      </form>
                    </details>`
                      : ''
                  }
                  ${
                    shared
                      ? html`<details class="inline sell-details">
                      <summary aria-label="Put ${r.name} in the party stash">To party…</summary>
                      <form class="sell-form card-stack" method="post" action="${ctx.url(`/pack/${id}/stash`)}">
                        ${ctx.csrfField()}
                        <label class="field tiny" for="${sid}-stash-qty">How many
                          <input id="${sid}-stash-qty" name="quantity" type="number" min="1" max="${sellable}" value="${sellable}" required>
                        </label>
                        <button class="btn btn-primary" type="submit">Put in the party stash</button>
                      </form>
                    </details>`
                      : ''
                  }`
                    : html`<span class="muted small">${Number(r.quantity) > 0 ? 'On offer' : 'Used up'}</span>`
                }
              </td>
            </tr>`;
}

function stashRow(ctx: Ctx, r: StackRow): Html {
  const id = Number(r.id);
  const tid = `take-${id}`;
  const qty = Number(r.quantity);
  return html`<tr>
                ${itemCell(r)}
                <td>${categoryTag(r.category, r.category_slug)}</td>
                <td>${qty}</td>
                <td class="nowrap">${fmtWeight(Number(r.weight) * qty)}</td>
                <td class="right">
                  <details class="inline sell-details">
                    <summary aria-label="Take ${r.name}">Take…</summary>
                    <form class="sell-form card-stack" method="post" action="${ctx.url(`/pack/stash/${id}/take`)}">
                      ${ctx.csrfField()}
                      <label class="field tiny" for="${tid}-qty">How many
                        <input id="${tid}-qty" name="quantity" type="number" min="1" max="${qty}" value="${qty}" required>
                      </label>
                      <button class="btn btn-primary" type="submit">Take into my pack</button>
                    </form>
                  </details>
                </td>
              </tr>`;
}

function saleItem(ctx: Ctx, s: SaleRow): Html {
  const base = ctx.url(`/pack/sales/${Number(s.id)}`);
  return html`<li class="sale-offer" style="padding:12px 0">
            <div class="row-between">
              <span><strong>${Number(s.quantity)} × ${s.name}</strong>${s.notes !== '' ? html` <span class="muted small">(${s.notes})</span>` : ''}
                · you asked ${coins(Number(s.asking_cp))}${s.status === 'sold' ? ` · sold for ${coins(s.price_cp)}` : ''}</span>
              <span class="status status-${s.status}">${SALE_LABELS[s.status] ?? s.status}</span>
            </div>
            ${s.dm_note !== '' ? html`<div class="muted small">DM: “${s.dm_note}”</div>` : ''}
            ${
              s.status === 'countered'
                ? html`<p class="notice notice-warn" style="margin:8px 0">Your DM offers <strong>${coins(Number(s.offer_cp))}</strong> for the lot.</p>
              <div class="actions">
                <form method="post" action="${base}/accept">
                  ${ctx.csrfField()}<input type="hidden" name="offer_cp" value="${Number(s.offer_cp)}">
                  <button class="btn btn-go" type="submit">Accept ${coins(Number(s.offer_cp))}</button>
                </form>
                <form method="post" action="${base}/decline">
                  ${ctx.csrfField()}
                  <button class="btn btn-ghost" type="submit">Decline</button>
                </form>
              </div>`
                : s.status === 'pending'
                  ? html`<form method="post" action="${base}/withdraw" style="margin-top:4px">
                ${ctx.csrfField()}
                <button class="link-btn" type="submit">Withdraw offer</button>
              </form>`
                  : ''
            }
          </li>`;
}

/**
 * A column heading that sorts the pack by it: descending the first time, then the other way each time it's clicked
 * again. The column it's sorted by has an arrow pointing the way it goes, and aria-sort.
 */
function sortHeader(ctx: Ctx, label: string, col: PackSort, p: PackView): Html {
  const current = p.sort === col;
  const next: SortDir = current && p.dir === 'desc' ? 'asc' : 'desc';
  const arrow = current ? html`<span class="sort-arrow" aria-hidden="true">${p.dir === 'desc' ? '▼' : '▲'}</span>` : '';
  return html`<th${current ? raw(` aria-sort="${p.dir === 'desc' ? 'descending' : 'ascending'}"`) : ''}><a class="sort-link${current ? ' sorted' : ''}" href="${ctx.url(`/pack?sort=${col}&dir=${next}`)}">${label}${arrow}<span class="visually-hidden">, sort ${SORT_WORDS[col][next]}</span></a></th>`;
}

export function packView(ctx: Ctx, p: PackView): Html {
  const { char, rows, shared, stash } = p;
  const c = coinParts(p.coin);
  const sales = [...p.offers, ...p.sold];
  return html`<div class="player-main">
  <main class="main">
    <header class="page-head">
      <div>
        <p class="muted" style="margin:0">${char.class_label}</p>
        <h1 class="page-title">${char.name}’s Pack</h1>
      </div>
      <div class="card coins" style="font-size:22px" id="pack-coins">
        ${shared ? html`<span class="muted small">Party purse</span>` : ''}
        <span><strong class="gp">${numberFormat(c.gp)}</strong> gp</span>
        <span><strong class="sp">${c.sp}</strong> sp</span>
        <span><strong class="cp">${c.cp}</strong> cp</span>
      </div>
    </header>
    ${
      shared
        ? html`<p class="muted" style="margin:0;max-width:680px">Your party shares one purse: purchases come out of it and sales go into it. Put things in the party stash for anyone in the party to take.</p>`
        : ''
    }

    <div class="table-wrap">
      <table class="ledger" id="pack" style="min-width:640px">
        <thead><tr>${
          rows.length > 1
            ? html`${sortHeader(ctx, 'Item', 'name', p)}${sortHeader(ctx, 'Category', 'category', p)}<th>Qty</th>${sortHeader(ctx, 'Weight', 'weight', p)}`
            : html`<th>Item</th><th>Category</th><th>Qty</th><th>Weight</th>`
        }<th><span class="visually-hidden">Actions</span></th></tr></thead>
        <tbody>
          ${join(rows.map((r) => packRow(ctx, r, shared, p.others)))}
          ${rows.length ? '' : html`<tr><td colspan="5" class="empty">Your pack is empty.</td></tr>`}
        </tbody>
      </table>
    </div>
    <div class="row-between" style="flex-wrap:wrap;gap:8px">
      ${
        rows.length
          ? html`<a class="small" href="${ctx.url('/pack/csv')}" download hx-boost="false">Export my pack as a CSV file</a>`
          : html`<span></span>`
      }
      ${carriedTotal(char, p.carried, true)}
    </div>

    ${
      shared
        ? html`<h2 class="section-title">Party stash</h2>
      <div class="table-wrap">
        <table class="ledger" id="party-stash" style="min-width:640px">
          <thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Weight</th><th><span class="visually-hidden">Take</span></th></tr></thead>
          <tbody>
            ${join(stash.map((r) => stashRow(ctx, r)))}
            ${stash.length ? '' : html`<tr><td colspan="5" class="empty">The party stash is empty.</td></tr>`}
          </tbody>
        </table>
      </div>`
        : ''
    }

    ${
      sales.length
        ? html`<h2 class="section-title">Your offers to sell</h2>
      <ul class="list-plain card" style="padding:0 18px" id="sales">
        ${join(sales.map((s) => saleItem(ctx, s)))}
      </ul>`
        : ''
    }

    ${
      p.orders.length
        ? html`<h2 class="section-title">Your orders</h2>
      <ul class="list-plain card" style="padding:0 18px">
        ${join(
          p.orders.map(
            (o) => html`<li style="padding:12px 0">
            <div class="row-between">
              <span><strong>${o.store_name}</strong> · ${o.unit_count} items · ${coins(o.total_cp)}</span>
              <span class="status status-${o.status}">${ORDER_LABELS[o.status] ?? o.status}</span>
            </div>
            ${
              o.status === 'approved' && o.pledges.length
                ? html`<div class="muted small">Chipped in: ${o.pledges.map((l) => `${l.name} ${coins(l.pays_cp)}`).join(', ')}</div>`
                : ''
            }
            ${o.status === 'declined' && o.dm_note !== '' ? html`<div class="muted small">DM: “${o.dm_note}”</div>` : ''}
          </li>`,
          ),
        )}
      </ul>`
        : ''
    }
  </main>
</div>`;
}
