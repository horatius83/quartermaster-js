import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { coinParts, coins, CP_PER_GP, numberFormat } from '../../lib/money.js';
import { fmtWeight, timeAgo } from '../../lib/text.js';
import type { CharacterWithLoad } from '../../repo/characters.js';
import type { RequestRow } from '../../repo/requests.js';
import type { SaleRow } from '../../repo/sales.js';
import type { StoreSummary } from '../../repo/stores.js';
import type { Campaign } from '../../repo/types.js';

/** A cart sent to the DM, as the dashboard lists it. */
export interface PendingCart {
  id: number;
  character_name: string;
  store_name: string;
  submitted_at: string;
  total_cp: number;
  unit_count: number;
}

export interface DashboardPage {
  campaign: Campaign | null;
  characters: CharacterWithLoad[];
  pending: PendingCart[];
  sales: SaleRow[];
  requests: RequestRow[];
  requestCount: number;
  stores: StoreSummary[];
  openStores: number;
  partyCoin: number;
  purse: { coin_cp: number; stacks: number };
  shared: boolean;
}

/** gp, sp and cp, as the party's cards show a purse. */
function coinLine(cp: number): Html {
  const p = coinParts(cp);
  return html`<div class="coins">
                <span><strong class="gp">${numberFormat(p.gp)}</strong> gp</span>
                <span><strong class="sp">${p.sp}</strong> sp</span>
                <span><strong class="cp">${p.cp}</strong> cp</span>
              </div>`;
}

/** A request's text on one line, cut to 90 characters with the ellipsis, as PHP's mb_strimwidth() cut it. */
export function requestSnippet(body: string, width = 90): string {
  const chars = Array.from(body.replace(/\s+/gu, ' '));
  return chars.length > width ? chars.slice(0, width - 1).join('') + '…' : chars.join('');
}

function characterCard(ctx: Ctx, c: CharacterWithLoad, shared: boolean): Html {
  const cap = Math.max(1, Number(c.carry_capacity));
  const load = Number(c.load_weight);
  const pct = Math.min(100, Math.round((load / cap) * 100));
  return html`<article class="card card-stack">
            <div class="row-between" style="align-items:baseline">
              <h3 class="card-title">${c.name}</h3>
              <span class="muted small">${c.class_label}</span>
            </div>
            <div class="muted small">${c.username ? 'Login: ' + c.username : 'No login yet'}</div>
            ${shared ? '' : coinLine(Number(c.coin_cp))}
            <div>
              <div class="row-between small muted"><span>Carrying</span><span>${fmtWeight(load)} / ${fmtWeight(c.carry_capacity)}</span></div>
              <div class="meter${load > cap ? ' over' : ''}" role="img" aria-label="${pct}% of carrying capacity"><span style="width: ${pct}%"></span></div>
            </div>
            <div class="row-between ledger-rule">
              <span class="muted small">${Number(c.item_count)} items</span>
              <a href="${ctx.url(`/dm/inventory/${Number(c.id)}`)}">Open pack →</a>
            </div>
          </article>`;
}

/** The DM's home: the party at a glance, and what's waiting on them. */
export function dashboardView(ctx: Ctx, p: DashboardPage): Html {
  const { characters, pending, sales, requests, stores, purse, shared } = p;
  const stacks = purse.stacks;
  return html`<main class="main">
  <header class="page-head">
    <div>
      <p class="muted" style="margin:0">${p.campaign?.name ?? ''}</p>
      <h1 class="page-title">The Party Ledger</h1>
    </div>
    <div class="actions">
      <a class="btn" href="${ctx.url('/dm/stores')}">Stores</a>
      <a class="btn btn-primary" href="${ctx.url('/dm/inventory')}">Give item to player</a>
    </div>
  </header>

  <section class="grid-stats" aria-label="At a glance">
    <div class="card stat"><div class="stat-value">${characters.length}</div><div class="muted">Adventurers</div></div>
    <div class="card stat"><div class="stat-value">${p.openStores}</div><div class="muted">Stores open</div></div>
    <div class="card stat"><div class="stat-value">${pending.length}</div><div class="muted">Carts to review</div></div>
    <div class="card stat"><div class="stat-value">${numberFormat(Math.trunc(p.partyCoin / CP_PER_GP))}</div><div class="muted">Party gold (gp)</div></div>
  </section>

  <div class="split">
    <section class="wide" aria-labelledby="party-h">
      <h2 id="party-h" class="section-title">The Party</h2>
      ${characters.length ? '' : html`<div class="card empty">No adventurers yet. <a href="${ctx.url('/dm/party')}">Add your players</a>.</div>`}
      <div class="grid-cards">
        ${
          shared || stacks
            ? html`<article class="card card-stack card-dashed" id="party-purse-card">
            <div class="row-between" style="align-items:baseline">
              <h3 class="card-title">Party purse</h3>
              <span class="muted small">${shared ? 'Shared by everyone' : 'No longer shared'}</span>
            </div>
            ${shared ? coinLine(purse.coin_cp) : ''}
            <div class="row-between ledger-rule">
              <span class="muted small">${stacks} ${stacks === 1 ? 'stack' : 'stacks'} in the stash</span>
              <a href="${ctx.url('/dm/party-stash')}">Open stash →</a>
            </div>
          </article>`
            : ''
        }
        ${join(characters.map((c) => characterCard(ctx, c, shared)))}
      </div>
    </section>

    <aside class="narrow">
      <section class="card-stack" aria-labelledby="carts-h">
        <h2 id="carts-h" class="section-title">Carts awaiting you</h2>
        ${pending.length ? '' : html`<p class="muted" style="margin:0">Nothing to review. The shops are quiet.</p>`}
        ${join(
          pending.map(
            (cart) => html`<a class="card card-dashed row-between" style="text-decoration:none;color:inherit" href="${ctx.url('/dm/carts')}">
            <span>
              <strong style="font-size:20px">${cart.character_name}</strong><br>
              <span class="muted small">${cart.store_name} · ${Number(cart.unit_count)} items · ${timeAgo(cart.submitted_at)}</span>
            </span>
            <span class="price">${coins(Number(cart.total_cp))}</span>
          </a>`,
          ),
        )}
      </section>

      ${
        sales.length
          ? html`<section class="card-stack" aria-labelledby="sales-h">
        <h2 id="sales-h" class="section-title">Offers to sell</h2>
        ${join(
          sales.map(
            (sale) => html`<a class="card card-dashed row-between" style="text-decoration:none;color:inherit" href="${ctx.url('/dm/sales')}">
            <span>
              <strong style="font-size:20px">${sale.character_name}</strong><br>
              <span class="muted small">${Number(sale.quantity)} × ${sale.name} · ${timeAgo(sale.created_at)}</span>
            </span>
            <span class="price">${coins(Number(sale.asking_cp))}</span>
          </a>`,
          ),
        )}
      </section>`
          : ''
      }

      ${
        requests.length
          ? html`<section class="card-stack" aria-labelledby="requests-h">
        <h2 id="requests-h" class="section-title">Player requests</h2>
        ${join(
          requests.map(
            (request) => html`<a class="card card-dashed" style="text-decoration:none;color:inherit" href="${ctx.url('/dm/requests')}">
            <strong style="font-size:20px">${request.character_name}</strong>
            <span class="muted small"> · ${timeAgo(request.created_at)}</span><br>
            <span class="muted small request-snippet">${requestSnippet(request.body)}</span>
          </a>`,
          ),
        )}
        ${
          p.requestCount > requests.length
            ? html`<a href="${ctx.url('/dm/requests')}">and ${p.requestCount - requests.length} more →</a>`
            : ''
        }
      </section>`
          : ''
      }

      <section class="card-stack" aria-labelledby="stores-h">
        <h2 id="stores-h" class="section-title">Stores</h2>
        ${
          stores.length
            ? html`<ul class="list-plain card" style="padding:0 18px">
          ${join(
            stores.map(
              (s) => html`<li class="row-between" style="padding:12px 0">
              <span>
                <a href="${ctx.url(`/dm/stores/${Number(s.id)}`)}" style="font-size:20px;color:var(--ink);text-decoration:none">${s.name}</a><br>
                <span class="muted small">${Number(s.stock_count)} items for sale</span>
              </span>
              <span class="status ${Number(s.is_open) ? 'status-open' : 'status-hidden'}">${Number(s.is_open) ? 'Open' : 'Hidden'}</span>
            </li>`,
            ),
          )}
        </ul>`
            : html`<p class="muted" style="margin:0">No stores yet. <a href="${ctx.url('/dm/stores')}">Open one</a>.</p>`
        }
      </section>
    </aside>
  </div>
</main>`;
}
