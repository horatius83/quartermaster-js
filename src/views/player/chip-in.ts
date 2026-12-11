// The player's Chip in page: the carts others in the party are asking for help with, where they promise coin toward one,
// and how the ones they helped with turned out. Its forms are plain (boosted) forms, so each choice redraws the page.

import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { timeAgo } from '../../lib/text.js';
import type { CartDetail } from '../../repo/carts.js';
import type { Character } from '../../repo/types.js';
import { categoryTag } from '../partials/common.js';
import { pledgeList } from '../partials/pledges.js';

export interface ChipInPage {
  char: Character;
  /** The coin in this character's own purse. */
  coin: number;
  asking: CartDetail[];
  helped: CartDetail[];
  shared: boolean;
}

function askingCard(ctx: Ctx, p: ChipInPage, cart: CartDetail): Html {
  const id = Number(cart.id);
  const mine = cart.pledges.find((l) => l.character_id === Number(p.char.id)) ?? null;
  const others = cart.pledges.filter((l) => l !== mine).reduce((sum, l) => sum + l.amount_cp, 0);
  const left = Math.max(0, cart.total_cp - others);
  const base = ctx.url(`/chip-in/${id}`);
  const lines = cart.lines.map(
    (l) => html`<li class="cart-line">
        <span class="name">${l.name}${categoryTag(l.category, l.category_slug, true)}${l.notes !== '' ? html`<br><span class="muted small">${l.notes}</span>` : ''}</span>
        <span class="muted">${Number(l.quantity)} ×</span>
        <span class="nowrap" style="min-width:70px;text-align:right">${coins(Number(l.quantity) * Number(l.unit_price_cp))}</span>
      </li>`,
  );
  return html`<article class="card card-stack" aria-labelledby="asking-${id}">
  <div class="row-between" style="align-items:flex-start">
    <div>
      <h2 id="asking-${id}" class="card-title" style="font-size:34px">${cart.character_name}</h2>
      <div class="muted small">at ${cart.store_name}</div>
    </div>
    ${cart.status === 'submitted' ? html`<span class="status status-submitted">Waiting on DM</span>` : html`<span class="status status-open">Still shopping</span>`}
  </div>

  <ul class="list-plain" style="border-top:1px dashed var(--rule)">
    ${join(lines, '\n    ')}
    ${lines.length ? '' : html`<li class="empty">Their cart is empty right now.</li>`}
  </ul>

  <div class="row-between" style="align-items:baseline">
    <span class="muted">Total, at ${cart.character_name}’s price</span>
    <span class="price price-lg">${coins(cart.total_cp)}</span>
  </div>
  ${pledgeList(cart, `Left for ${cart.character_name}`, Number(p.char.id))}

  ${
    left > 0
      ? html`<form class="form-row" method="post" action="${base}">
    ${ctx.csrfField()}
    <label class="field grow" for="amount-${id}">Your share <span class="small">(up to ${coins(Math.min(left, p.coin))})</span>
      <input id="amount-${id}" name="amount" maxlength="40" required placeholder="e.g. 20 gp" value="${mine ? coins(mine.amount_cp) : ''}">
    </label>
    <button class="btn ${mine ? 'btn-ghost' : 'btn-go'}" type="submit">${mine ? 'Change' : 'Chip in'}</button>
  </form>`
      : cart.total_cp > 0
        ? html`<p class="notice notice-ok" style="margin:0">It’s covered.</p>`
        : ''
  }
  ${
    mine
      ? html`<form method="post" action="${base}/withdraw">
    ${ctx.csrfField()}
    <button class="link-btn" type="submit">Take back my share</button>
  </form>`
      : ''
  }
</article>`;
}

function helpedItem(p: ChipInPage, cart: CartDetail): Html {
  const mine = cart.pledges.find((l) => l.character_id === Number(p.char.id));
  const approved = cart.status === 'approved';
  return html`<li class="row-between" style="padding:12px 0">
          <span><strong>${cart.character_name}</strong> · ${cart.store_name} · ${
            approved ? `you paid ${coins(mine?.pays_cp ?? 0)}` : `you keep your ${coins(mine?.amount_cp ?? 0)}`
          } <span class="muted small">${timeAgo(cart.decided_at)}</span></span>
          <span class="status status-${cart.status}">${approved ? 'Approved' : 'Declined'}</span>
        </li>`;
}

export function chipInView(ctx: Ctx, p: ChipInPage): Html {
  return html`<div class="player-main">
  <main class="main">
    <header>
      <h1 class="page-title">Chip in</h1>
      <p class="muted" style="margin:6px 0 0;max-width:680px">${
        p.shared
          ? 'Your party shares one purse, so it already pays for everyone’s carts.'
          : 'Help someone in your party pay for what’s in their cart, even at a shop you can’t use. What you promise stays in your purse until your DM approves the cart. To ask for help yourself, use the button in your own cart.'
      }</p>
    </header>

    ${p.asking.length || p.shared ? '' : html`<div class="card empty">Nobody is asking for help with a purchase right now.</div>`}
    ${
      p.asking.length
        ? html`<div class="grid-cards" style="grid-template-columns:repeat(auto-fill,minmax(min(340px,100%),1fr));align-items:start">
      ${join(p.asking.map((c) => askingCard(ctx, p, c)))}
    </div>`
        : ''
    }

    ${
      p.helped.length
        ? html`<h2 class="section-title">Carts you helped with</h2>
      <ul class="list-plain card" style="padding:0 18px">
        ${join(p.helped.map((c) => helpedItem(p, c)))}
      </ul>`
        : ''
    }
  </main>
</div>`;
}
