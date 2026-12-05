// Offers to sell: players' offers waiting on the DM, counter-offers waiting on the player, and the ones lately settled.

import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { timeAgo } from '../../lib/text.js';
import type { SaleRow } from '../../repo/sales.js';
import { categoryTag } from '../partials/common.js';

const STATUS_LABELS: Record<string, string> = { pending: 'Pending', countered: 'Countered', sold: 'Sold', rejected: 'Rejected', declined: 'Declined' };

/** An offer to sell as the DM sees it: accept the asking price, counter, or reject while it's open. */
export function saleCard(ctx: Ctx, sale: SaleRow): Html {
  const open = sale.status === 'pending' || sale.status === 'countered';
  const label = STATUS_LABELS[sale.status] ?? sale.status;
  const when =
    sale.status === 'pending'
      ? 'sent ' + timeAgo(sale.created_at)
      : sale.status === 'countered'
        ? 'you countered ' + timeAgo(sale.countered_at)
        : sale.status === 'declined'
          ? 'player declined ' + timeAgo(sale.decided_at)
          : label.toLowerCase() + ' ' + timeAgo(sale.decided_at);
  const qty = Number(sale.quantity);
  const list = Number(sale.list_price_cp);
  const held = Number(sale.held);
  const asking = Number(sale.asking_cp);
  const coin = Number(sale.coin_cp);
  const fid = `sale-${Number(sale.id)}`;
  const base = ctx.url(`/dm/sales/${Number(sale.id)}`);
  return html`<article id="${fid}" class="card card-stack sale-card">
  <div class="row-between" style="align-items:flex-start">
    <div>
      <h3 class="card-title" style="font-size:34px">${sale.character_name}</h3>
      <div class="muted small">wants to sell · ${when}</div>
    </div>
    <span class="status status-${sale.status}">${label}</span>
  </div>

  <ul class="list-plain" style="border-top:1px dashed var(--rule)">
    <li class="cart-line">
      <span class="name">${sale.name}${categoryTag(sale.category, sale.category_slug, true)}
        ${sale.notes !== '' ? html`<br><span class="muted small">${sale.notes}</span>` : ''}
        ${
          open && held < qty
            ? html`<br><span class="small" style="color:var(--clay-dark)">${held ? `Only ${held} left in the pack` : 'No longer in the pack'}</span>`
            : ''
        }
      </span>
      <span class="muted">${qty} ×</span>
      <span class="nowrap muted small" style="min-width:70px;text-align:right">${list ? coins(list) + ' each in the catalog' : ''}</span>
    </li>
  </ul>

  <div class="row-between" style="align-items:baseline">
    <span class="muted">Asking</span>
    <span class="price price-lg">${coins(asking)}</span>
  </div>
  ${
    sale.offer_cp !== null
      ? html`<div class="row-between" style="align-items:baseline">
    <span class="muted">Your counter-offer</span>
    <span class="price price-lg">${coins(Number(sale.offer_cp))}</span>
  </div>`
      : ''
  }
  ${
    sale.status === 'sold'
      ? html`<div class="row-between" style="align-items:baseline">
    <span class="muted">Sold for</span>
    <span class="price price-lg">${coins(sale.price_cp)}</span>
  </div>`
      : ''
  }

  ${sale.player_note !== '' ? html`<p class="notice notice-warn" style="margin:0">“${sale.player_note}”</p>` : ''}

  ${
    sale.status === 'countered'
      ? html`<p class="notice notice-warn" style="margin:0">Waiting on the player to accept or decline. You can change your offer, take it back, or accept their asking price after all.</p>`
      : ''
  }
  ${
    open
      ? html`<p class="notice notice-ok" style="margin:0">${Number(sale.shared_purse) ? 'Party purse' : 'Purse'}: ${coins(coin)} → ${coins(coin + asking)} at the asking price.</p>
  <div class="actions">
    <button class="btn btn-go" type="button" style="flex:1 1 120px"
      hx-post="${base}/accept" hx-target="closest article" hx-swap="outerHTML">Accept ${coins(asking)}</button>
  </div>

  <form class="card-stack" hx-post="${base}/counter" hx-target="closest article" hx-swap="outerHTML">
    <div class="form-row">
      <label class="field mid" for="${fid}-offer">Counter-offer, for all
        <input id="${fid}-offer" name="offer" maxlength="40" placeholder="e.g. 6 gp"${sale.offer_cp !== null ? html` value="${coins(Number(sale.offer_cp))}"` : ''}>
      </label>
      <label class="field grow" for="${fid}-note">Note <span class="small">(optional, shown to the player)</span>
        <input id="${fid}-note" name="dm_note" maxlength="500" placeholder="The fence won’t go higher…" value="${sale.dm_note}">
      </label>
    </div>
    <div class="actions">
      <button class="btn" type="submit">${sale.offer_cp !== null ? 'Change counter-offer' : 'Send counter-offer'}</button>
      <button class="btn btn-ghost" type="button"
        hx-post="${base}/reject" hx-target="closest article" hx-swap="outerHTML">${sale.status === 'countered' ? 'Withdraw and reject' : 'Reject'}</button>
    </div>
  </form>`
      : sale.dm_note !== ''
        ? html`<p class="muted small" style="margin:0">Your note: “${sale.dm_note}”</p>`
        : ''
  }
</article>`;
}

const cardGrid = (ctx: Ctx, sales: SaleRow[]) =>
  html`<div class="grid-cards" style="grid-template-columns:repeat(auto-fill,minmax(340px,1fr));align-items:start">
    ${join(sales.map((s) => saleCard(ctx, s)))}
  </div>`;

export function salesView(ctx: Ctx, p: { pending: SaleRow[]; waiting: SaleRow[]; recent: SaleRow[] }): Html {
  return html`<main class="main">
  <header>
    <h1 class="page-title">Offers to sell</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">Players offer things from their packs here. Accepting pays the asking price into their purse (or the party purse, if the party shares one) and takes the items from their pack. A counter-offer goes back to the player to accept or decline; nothing changes hands until they do. Rejecting leaves the items where they are.</p>
  </header>

  ${p.pending.length ? '' : html`<div class="card empty">No offers are waiting. Players make them from <em>My pack</em>.</div>`}
  ${cardGrid(ctx, p.pending)}

  ${
    p.waiting.length
      ? html`<h2 class="section-title">Waiting on the player</h2>
    ${cardGrid(ctx, p.waiting)}`
      : ''
  }

  ${
    p.recent.length
      ? html`<h2 class="section-title">Recently settled</h2>
    ${cardGrid(ctx, p.recent)}`
      : ''
  }
</main>`;
}
