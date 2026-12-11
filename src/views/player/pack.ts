// The player's own pack: their stacks (to use up, offer for sale, hand to another player, or put in the party stash),
// the party stash, their offers to sell and their orders. Its forms are plain (boosted) forms, so each action redraws
// the whole page, except − / +, which redraw only their row.

import type { Ctx } from '../../http/context.js';
import { html, join, raw, type Html } from '../../lib/html.js';
import { coinParts, coins, numberFormat } from '../../lib/money.js';
import { fmtWeight } from '../../lib/text.js';
import type { CartDetail } from '../../repo/carts.js';
import { bundleOf, type StackRow } from '../../repo/inventory.js';
import type { SaleRow } from '../../repo/sales.js';
import type { Character } from '../../repo/types.js';
import { categoryTag } from '../partials/common.js';
import { carriedTotal, type NamedCharacter } from '../partials/pack.js';

/** A stack in the pack, with how many of it aren't on offer to sell. */
export type PackStack = StackRow & { sellable: number };

export interface PackView {
  char: Character;
  rows: PackStack[];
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

/** An item's name, notes and description, as the pack and stash tables show them. */
function itemCell(r: StackRow): Html {
  return html`<td><div class="item-name">${r.name}</div>${r.notes !== '' ? html`<div class="muted small">${r.notes}</div>` : ''}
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
 * How many a stack holds, with − and + to use one or put one back. A bundle ("Arrows (20)") has a button to unpack one
 * instead: − on it would use up all 20. Once − has used up the stack, + names the item, as its row is gone. With none to
 * use, − does nothing; it's aria-disabled rather than disabled so it keeps the keyboard's focus.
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
                  <button class="link-btn" type="submit" aria-label="Unpack one ${r.name} into ${bundle.size} single ${bundle.single}">Unpack one</button>
                </form>`
                    : ''
                }</div></td>`;
  }
  const url = ctx.url(`/pack/${id}/qty`);
  const plusUrl = qty > 0 ? url : ctx.url('/pack/put-back');
  const plusVals = JSON.stringify(qty > 0 ? { delta: 1 } : { item_id: Number(r.item_id), notes: r.notes });
  const use = Number(r.sellable) > 0 ? html` hx-post="${url}" hx-vals='{"delta": -1}' hx-target="closest tr" hx-swap="outerHTML"` : raw(' aria-disabled="true"');
  return html`<td>
                <div class="stepper">
                  <button class="round-btn" type="button" aria-label="Use one ${r.name}"${use}>−</button>
                  <output>${qty}</output>
                  <button class="round-btn" type="button" aria-label="Put back one ${r.name}"
                    hx-post="${plusUrl}" hx-vals="${plusVals}" hx-target="closest tr" hx-swap="outerHTML">+</button>
                </div>
              </td>`;
}

/** A stack in the pack. One − has just used up is drawn once more with a quantity of 0, until the page is next loaded. */
export function packRow(ctx: Ctx, r: PackStack, shared: boolean, others: NamedCharacter[]): Html {
  const id = Number(r.id);
  const sid = `sell-${id}`;
  const sellable = Number(r.sellable);
  // The id lets assets/app.js keep the description open when − / + draw the row again.
  return html`<tr id="pack-row-${id}">
              ${itemCell(r)}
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
      <table class="ledger" style="min-width:640px">
        <thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Weight</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
        <tbody>
          ${join(rows.map((r) => packRow(ctx, r, shared, p.others)))}
          ${rows.length ? '' : html`<tr><td colspan="5" class="empty">Your pack is empty.</td></tr>`}
        </tbody>
      </table>
    </div>
    ${carriedTotal(char, p.carried, true)}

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
