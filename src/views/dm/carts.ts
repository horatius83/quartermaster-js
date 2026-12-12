// Cart review: carts players sent, to approve, adjust or decline, and the ones lately settled.

import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { namedWithNotes, timeAgo } from '../../lib/text.js';
import type { CartDetail } from '../../repo/carts.js';
import { categoryTag } from '../partials/common.js';
import { pledgeList } from '../partials/pledges.js';

const STATUS_LABELS: Record<CartDetail['status'], string> = { submitted: 'Pending', approved: 'Approved', declined: 'Declined', open: 'Open' };

/** A cart as the DM reviews it. While it waits on them, its quantities and prices can be changed in place. */
export function cartCard(ctx: Ctx, cart: CartDetail): Html {
  const pending = cart.status === 'submitted';
  const coin = Number(cart.coin_cp);
  const owed = cart.owed_cp;
  const short = owed > coin;
  const label = STATUS_LABELS[cart.status];
  const when = pending ? 'sent ' + timeAgo(cart.submitted_at) : label.toLowerCase() + ' ' + timeAgo(cart.decided_at);
  const purseName = Number(cart.shared_purse) ? 'party purse' : 'purse';
  const lines = cart.lines.map((l) => {
    const id = Number(l.id);
    const qty = Number(l.quantity);
    const listed = l.list_price_cp ?? l.unit_price_cp;
    const named = namedWithNotes(l.name, l.notes);
    return html`<li class="cart-line">
        <span class="name">${l.name}${categoryTag(l.category, l.category_slug, true)}
          ${l.notes !== '' ? html`<br><span class="muted small">${l.notes}</span>` : ''}
          ${
            pending
              ? html`<br><span class="small">
              <label class="visually-hidden" for="cp-${id}">Price of one ${named}, in this cart</label>
              at <input class="input-sm" style="width:96px" id="cp-${id}" name="price" value="${coins(Number(l.unit_price_cp))}"
                placeholder="${coins(Number(listed))}"
                hx-post="${ctx.url(`/dm/cart-items/${id}/price`)}" hx-trigger="change" hx-target="closest article" hx-swap="outerHTML">
              each${l.list_price_cp !== null ? html` <span class="muted">· listed at ${coins(Number(l.list_price_cp))}</span>` : ''}
            </span>`
              : ''
          }
          ${
            pending && l.stock_left !== null && Number(l.stock_left) < qty
              ? html`<br><span class="small" style="color:var(--clay-dark)">Only ${Number(l.stock_left)} in stock</span>`
              : ''
          }
        </span>
        ${
          pending
            ? html`<label class="visually-hidden" for="cq-${id}">Quantity of ${named}</label>
          <input class="input-sm" style="width:64px" id="cq-${id}" type="number" min="0" name="quantity" value="${qty}"
            hx-post="${ctx.url(`/dm/cart-items/${id}`)}" hx-trigger="change" hx-target="closest article" hx-swap="outerHTML">`
            : html`<span class="muted">${qty} ×</span>`
        }
        <span class="nowrap" style="min-width:70px;text-align:right">${coins(qty * Number(l.unit_price_cp))}</span>
      </li>`;
  });
  const base = ctx.url(`/dm/carts/${Number(cart.id)}`);
  return html`<article id="cart-${Number(cart.id)}" class="card card-stack">
  <div class="row-between" style="align-items:flex-start">
    <div>
      <h3 class="card-title" style="font-size:34px">${cart.character_name}</h3>
      <div class="muted small">at ${cart.store_name} · ${when}</div>
      ${
        // The share its prices were sent at, which the DM may have changed since (it doesn't change the cart).
        cart.status !== 'open' && Number(cart.price_pct) !== 100
          ? html`<div class="small" style="color:var(--clay-dark)">Sent at ${Number(cart.price_pct)}% of shelf prices</div>`
          : ''
      }
    </div>
    <span class="status status-${cart.status}">${label}</span>
  </div>

  <ul class="list-plain" style="border-top:1px dashed var(--rule)">
    ${join(lines, '\n    ')}
    ${cart.lines.length ? '' : html`<li class="empty">Empty cart.</li>`}
  </ul>

  <div class="row-between" style="align-items:baseline">
    <span class="muted">Total</span>
    <span class="price price-lg">${coins(cart.total_cp)}</span>
  </div>

  ${pledgeList(cart, cart.status === 'approved' ? 'From their own purse' : `Left for ${cart.character_name}`, null, pending)}

  ${cart.player_note !== '' ? html`<p class="notice notice-warn" style="margin:0">“${cart.player_note}”</p>` : ''}

  ${
    pending
      ? html`<p class="notice ${short ? 'notice-err' : 'notice-ok'}" style="margin:0">
      ${
        short
          ? html`Short on coin: ${purseName} holds ${coins(coin)}, needs ${coins(owed - coin)} more.`
          : html`${purseName[0]!.toUpperCase() + purseName.slice(1)}: ${coins(coin)} → ${coins(coin - owed)} after purchase.`
      }
    </p>
    <div class="actions">
      <button class="btn btn-go" type="button" style="flex:1 1 120px"
        hx-post="${base}/approve" hx-vals='${JSON.stringify({ seen: cart.signature })}' hx-target="closest article" hx-swap="outerHTML">Approve</button>
    </div>
    <form class="form-row" hx-post="${base}/decline" hx-target="closest article" hx-swap="outerHTML">
      <label class="field grow">Reason <span class="small">(optional, shown to the player)</span>
        <input name="dm_note" maxlength="500" placeholder="The shopkeeper won’t haggle…">
      </label>
      <button class="btn btn-ghost" type="submit">Decline</button>
    </form>`
      : cart.dm_note !== ''
        ? html`<p class="muted small" style="margin:0">Your note: “${cart.dm_note}”</p>`
        : ''
  }
</article>`;
}

const cardGrid = (ctx: Ctx, carts: CartDetail[]) =>
  html`<div class="grid-cards" style="grid-template-columns:repeat(auto-fill,minmax(340px,1fr));align-items:start">
    ${join(carts.map((c) => cartCard(ctx, c)))}
  </div>`;

export function cartsView(ctx: Ctx, p: { pending: CartDetail[]; recent: CartDetail[] }): Html {
  return html`<main class="main">
  <header>
    <h1 class="page-title">Carts awaiting your nod</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">Approving a cart takes the coin from the player’s purse (or the party purse, if the party shares one), puts the items in their pack and lowers the store’s stock. When others in the party chipped in, their shares come out of their own purses and the player pays the rest. Change a quantity to adjust a cart before you approve it (0 removes the line), or a price to settle a haggle: it changes what that line costs in this cart only, not on the shelf. Clear a price to put it back at the one the shop listed.</p>
  </header>

  ${p.pending.length ? '' : html`<div class="card empty">No carts are waiting. Players send them from the shops you open.</div>`}
  ${cardGrid(ctx, p.pending)}

  ${
    p.recent.length
      ? html`<h2 class="section-title">Recently settled</h2>
    ${cardGrid(ctx, p.recent)}`
      : ''
  }
</main>`;
}
