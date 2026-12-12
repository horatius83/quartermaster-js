// The player's shops: a store's wares, filtered by category and tag, beside their cart for it.

import type { Ctx } from '../../http/context.js';
import { attr, html, join, raw, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { fmtWeight, namedWithNotes } from '../../lib/text.js';
import type { CartDetail } from '../../repo/carts.js';
import { SERVICE_SLUG } from '../../repo/items.js';
import type { Store, Ware } from '../../repo/stores.js';
import { categoryTag, stepper } from '../partials/common.js';
import { pledgeList } from '../partials/pledges.js';

export interface WaresView {
  store: Pick<Store, 'id' | 'name' | 'blurb'>;
  wares: (Ware & { tags: string[] })[];
  /** The categories on offer, slug to name, in shelf order. */
  catsHere: Map<string, string>;
  cat: string;
  tags: string[];
  tagsHere: string[];
}

/** A link to a store's wares filtered by a category and tags: cat=…&tag[0]=…&tag[1]=… */
function filteredHref(base: string, cat: string, tags: readonly string[]): string {
  const params = new URLSearchParams();
  if (cat !== '') params.append('cat', cat);
  tags.forEach((tag, i) => params.append(`tag[${i}]`, tag));
  const query = params.toString();
  return query === '' ? base : `${base}?${query}`;
}

/** A store's wares, those on sale first, with the category and tag chips that filter them. */
export function shopWares(ctx: Ctx, p: WaresView): Html {
  const { store, wares, catsHere, cat, tags, tagsHere } = p;
  const base = ctx.url(`/shop/${Number(store.id)}`);
  const catChips = [['', 'All'] as [string, string], ...catsHere].map(([slug, name]) => {
    const href = filteredHref(base, slug, tags);
    return html`<a class="chip" href="${href}" hx-get="${href}" hx-target="#wares" hx-swap="outerHTML" hx-push-url="true"${cat === slug ? raw(' aria-current="true"') : ''}>${name}</a>`;
  });
  const tagChips = tagsHere.map((tag) => {
    const picked = tags.includes(tag);
    const href = filteredHref(base, cat, picked ? tags.filter((t) => t !== tag) : [...tags, tag]);
    return html`<a class="chip chip-sm" href="${href}" hx-get="${href}" hx-target="#wares" hx-swap="outerHTML" hx-push-url="true"${picked ? raw(' aria-current="true"') : ''}>${tag}</a>`;
  });
  const card = (w: WaresView['wares'][number]) => {
    const soldOut = w.quantity !== null && Number(w.quantity) <= 0;
    return html`<article class="card ware">
        ${categoryTag(w.category, w.category_slug)}
        ${w.on_sale ? html`<h3 class="card-title">${w.name}</h3>` : html`<h2 class="card-title">${w.name}</h2>`}
        ${w.notes !== '' ? html`<p class="muted" style="margin:-4px 0 0">${w.notes}</p>` : ''}
        ${
          (w.description ?? '') !== ''
            ? html`<details class="item-desc">
          <summary>About the ${w.name}</summary>
          <p>${w.description}</p>
        </details>`
            : ''
        }
        ${w.tags.length ? html`<div class="item-tags">${join(w.tags.map((tag) => html`<span class="item-tag">${tag}</span>`))}</div>` : ''}
        <div class="row-between muted small">
          <span>${w.category_slug === SERVICE_SLUG ? 'Nothing to carry' : fmtWeight(w.weight)}</span>
          <span>${w.quantity === null ? 'Plenty' : soldOut ? 'Sold out' : `${Number(w.quantity)} left`}</span>
        </div>
        <div class="ware-foot">
          ${
            w.was_cp !== null
              ? html`<span><span class="price">${coins(Number(w.price_cp))}</span> <span class="price-was">was <s>${coins(w.was_cp)}</s></span></span>`
              : html`<span class="price">${coins(Number(w.price_cp))}</span>`
          }
          <button class="btn btn-dark" type="button"${attr('disabled', soldOut)}
            hx-post="${ctx.url(`/shop/${Number(store.id)}/add`)}" hx-vals='{"stock_id": ${Number(w.id)}}'
            hx-target="#cart" hx-swap="outerHTML" aria-label="Add ${namedWithNotes(w.name, w.notes)} to cart">Add to cart</button>
        </div>
      </article>`;
  };
  const onSale = wares.filter((w) => w.on_sale);
  const others = wares.filter((w) => !w.on_sale);
  // Each chip's link is built from what's showing now, so a second click before the page updates is ignored rather
  // than losing the first.
  return html`<div id="wares" class="card-stack" style="gap:16px">
  <div style="display:contents" hx-sync="this:drop">
  ${
    catsHere.size > 1 || cat !== ''
      ? html`<nav class="chips" aria-label="Filter by category">
    ${join(catChips, '\n    ')}
  </nav>`
      : ''
  }
  ${
    tagsHere.length
      ? html`<nav class="chips" aria-label="Filter by tag">
    ${join(tagChips, '\n    ')}
  </nav>`
      : ''
  }
  </div>
  ${
    onSale.length
      ? html`<section class="on-sale-shelf" aria-labelledby="on-sale-h">
    <h2 id="on-sale-h">On sale</h2>
    <div class="grid-cards">
    ${join(onSale.map(card), '\n    ')}
    </div>
  </section>`
      : ''
  }
  ${
    others.length
      ? html`<div class="grid-cards" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">
    ${join(others.map(card), '\n    ')}
  </div>`
      : ''
  }
  ${wares.length ? '' : html`<div class="card empty">${tags.length ? 'Nothing here has all of those tags.' : 'The shelves are bare right now.'}</div>`}
</div>`;
}

/** Asking the party to chip in on a cart, who has, and stopping. */
function poolSection(cart: CartDetail, base: string): Html {
  if (!cart.pooled) {
    return html`<div>
    <button class="btn btn-ghost" type="button" style="width:100%" hx-post="${base}/pool" hx-vals='{"on": 1}' hx-target="#cart" hx-swap="outerHTML">Ask the party to chip in</button>
    <p class="muted small" style="margin:4px 0 0;text-align:center">They’ll see what’s in this cart, and can promise coin toward it.</p>
  </div>`;
  }
  const confirm = cart.pledges.length ? html` hx-confirm="Stop asking? You’ll lose what your party promised."` : '';
  return html`<div class="card-stack">
    ${cart.pledges.length ? pledgeList(cart, 'Left for you') : html`<p class="muted small" style="margin:0">You’ve asked your party to chip in. Nobody has yet.</p>`}
    <button class="link-btn" type="button" style="align-self:flex-start" hx-post="${base}/pool" hx-vals='{"on": 0}' hx-target="#cart" hx-swap="outerHTML"${confirm}>Stop asking the party</button>
  </div>`;
}

/**
 * The player's cart for a store: open to change, or waiting on the DM. coin is what the purse that pays holds, and
 * canPool whether there's anyone to ask to chip in.
 */
export function shopCart(ctx: Ctx, p: { store: Pick<Store, 'id' | 'name'>; cart: CartDetail | null; coin: number; shared: boolean; canPool: boolean }): Html {
  const { store, cart, coin, shared } = p;
  const waiting = cart?.status === 'submitted';
  const lines = cart?.lines ?? [];
  const total = cart?.total_cp ?? 0;
  const owed = cart?.owed_cp ?? 0;
  const items = lines.map((l) => {
    const u = ctx.url(`/shop/line/${Number(l.id)}`);
    const label = namedWithNotes(l.name, l.notes);
    const qty = Number(l.quantity);
    return html`<li class="cart-line">
          <span class="name">${l.name}${l.notes !== '' ? html`<br><span class="muted small">${l.notes}</span>` : ''}
            ${
              l.list_price_cp !== null
                ? html`<br><span class="muted small">${coins(Number(l.unit_price_cp))} each · listed at ${coins(Number(l.list_price_cp))}</span>`
                : ''
            }
          </span>
          ${
            waiting
              ? html`<span class="muted">${qty} ×</span>`
              : stepper({ key: `line-${Number(l.id)}`, url: u, target: '#cart', count: qty, labels: [`One fewer ${label}`, `One more ${label}`], small: true })
          }
          <span class="nowrap" style="min-width:64px;text-align:right">${coins(qty * Number(l.unit_price_cp))}</span>
        </li>`;
  });
  const base = ctx.url(`/shop/${Number(store.id)}`);
  return html`<aside id="cart" class="card cart-panel" aria-labelledby="cart-h">
  <h2 id="cart-h" class="card-title" style="font-size:38px">Your cart</h2>
  <div class="muted small" style="margin-top:-8px">for ${store.name}</div>

  ${waiting ? html`<p class="notice notice-warn" style="margin:0">Waiting on your DM. You’ll see the result in <a href="${ctx.url('/pack')}">My pack</a>.</p>` : ''}

  ${
    lines.length
      ? html`<ul class="list-plain">
      ${join(items, '\n      ')}
    </ul>`
      : html`<p class="muted" style="margin:8px 0">Nothing here yet. Browse the shelves and add what you need.</p>`
  }

  <div class="row-between" style="align-items:baseline">
    <span class="muted">Total</span>
    <span class="price price-lg">${coins(total)}</span>
  </div>

  ${cart && (cart.pooled || (p.canPool && lines.length)) ? poolSection(cart, base) : ''}

  ${
    lines.length
      ? html`<p class="notice ${owed > coin ? 'notice-err' : 'notice-ok'}" style="margin:0">
      ${
        owed > coin
          ? `${cart?.pledges.length ? 'Your part is ' : 'That’s '}${coins(owed - coin)}${shared ? ' more than the party purse holds.' : ' more than your purse holds.'}`
          : `${shared ? 'The party purse will have ' : 'You’ll have '}${coins(coin - owed)} left.`
      }
    </p>`
      : ''
  }

  ${
    waiting
      ? html`${cart.player_note !== '' ? html`<p class="muted small" style="margin:0">Your note: “${cart.player_note}”</p>` : ''}
    <button class="btn btn-ghost" type="button" hx-post="${base}/withdraw" hx-target="#cart" hx-swap="outerHTML">Withdraw to make changes</button>`
      : lines.length
        ? // − / + and Add redraw the cart; hx-preserve keeps the note being typed.
        html`<form class="card-stack" hx-post="${base}/submit" hx-target="#cart" hx-swap="outerHTML">
      <label class="field">Note to the DM (optional)
        <textarea id="cart-note" hx-preserve="true" name="player_note" rows="2" maxlength="500" placeholder="Haggling? Trading something in?"></textarea>
      </label>
      <button class="btn btn-primary btn-big" type="submit">Send to DM for approval</button>
      <p class="muted small" style="margin:0;text-align:center">${shared ? 'It’s paid from the party purse, once your DM approves.' : 'Coin is only spent once your DM approves.'}</p>
    </form>`
        : ''
  }
</aside>`;
}

export function shopView(
  ctx: Ctx,
  p: WaresView & { stores: Pick<Store, 'id' | 'name'>[]; store: Pick<Store, 'id' | 'name' | 'blurb'>; cart: CartDetail | null; coin: number; shared: boolean; canPool: boolean },
): Html {
  return html`<div class="player-main">
  <main class="main" style="flex:999 1 560px" hx-history="false">
    <nav class="pills" aria-label="Shops in town">
      ${join(
        p.stores.map(
          (s) =>
            html`<a class="pill" href="${ctx.url(`/shop/${Number(s.id)}`)}"${Number(s.id) === Number(p.store.id) ? raw(' aria-current="page"') : ''}>${s.name}</a>`,
        ),
      )}
    </nav>
    <div>
      <h1 class="page-title">${p.store.name}</h1>
      ${p.store.blurb !== '' ? html`<p class="muted" style="margin:4px 0 0">“${p.store.blurb}”</p>` : ''}
    </div>
    ${shopWares(ctx, p)}
  </main>
  ${shopCart(ctx, p)}
</div>`;
}

export function noShopsView(ctx: Ctx): Html {
  return html`<div class="player-main">
  <main class="main">
    <h1 class="page-title">The market is quiet</h1>
    <p class="muted">No shops are open to you right now. Your DM opens them when you reach town.</p>
    <p><a class="btn" href="${ctx.url('/pack')}">Look through my pack</a></p>
  </main>
</div>`;
}
