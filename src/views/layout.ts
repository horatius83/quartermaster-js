import { createHash } from 'node:crypto';
import type { Ctx } from '../http/context.js';
import { attr, html, raw, type Html } from '../lib/html.js';
import type { LayoutData, Shell } from '../repo/layout.js';
import type { User } from '../repo/types.js';
import { badge, iconPouch, pursePill } from './partials/common.js';

type Nav = (key: string, href: string, label: string, extra?: Html | '') => Html;

function signOut(ctx: Ctx, user: User, cls = 'nav-link nav-button', label?: string): Html {
  return html`<form method="post" action="${ctx.url('/logout')}">
      ${ctx.csrfField()}
      <button class="${cls}" type="submit">${label ?? `Sign out (${user.username})`}</button>
    </form>`;
}

function dmShell(ctx: Ctx, data: Extract<Shell, { role: 'dm' }>, nav: Nav, content: Html): Html {
  const { user, campaigns: allCampaigns, campaign: here, carts, sales, requests, claims, joins, hasAdmin } = data;
  const picker =
    allCampaigns.length > 1
      ? html`<form class="campaign-switch" hx-post="${ctx.url('/dm/campaigns/switch')}" hx-trigger="change">
        <label class="visually-hidden" for="campaign-switch">Campaign</label>
        <select id="campaign-switch" name="campaign_id">
          ${allCampaigns.map((c) => html`<option value="${Number(c.id)}"${attr('selected', Number(c.id) === Number(here?.id))}>${c.name}</option>`)}
        </select>
      </form>`
      : html`<p class="campaign-name">${here?.name ?? ''}</p>`;
  return html`<div class="shell">
  <nav class="sidebar" aria-label="Main">
    <a class="brand" href="${ctx.url('/dm')}">
      ${iconPouch()}
      <span>Quartermaster</span>
    </a>
    ${picker}
    ${nav('dashboard', '/dm', 'Dashboard')}
    ${nav('inventory', '/dm/inventory', 'Player inventories')}
    ${nav('history', '/dm/history', 'Pack history')}
    ${nav('loot', '/dm/loot', 'Loot', badge({ id: 'loot-badge', count: claims, inline: true, label: 'claims to hand out' }))}
    ${nav('stores', '/dm/stores', 'Stores')}
    ${nav('catalog', '/dm/catalog', 'Item catalog')}
    ${nav('carts', '/dm/carts', 'Cart review', badge({ id: 'cart-badge', count: carts, inline: true }))}
    ${nav('sales', '/dm/sales', 'Sale offers', badge({ id: 'sale-badge', count: sales, inline: true }))}
    ${nav('requests', '/dm/requests', 'Player requests', badge({ id: 'request-badge', count: requests, inline: true, label: 'requests waiting' }))}
    ${nav('party', '/dm/party', 'Party & logins', badge({ id: 'join-badge', count: joins, inline: true, label: 'players asking to join' }))}
    <div class="nav-rule"></div>
    ${nav('campaigns', '/dm/campaigns', 'Campaigns')}
    ${nav('password', '/account/password', 'Change password')}
    <a class="nav-link" href="${ctx.url('/assets/srd-notices.txt')}" download="srd-notices.txt" hx-boost="false">SRD licences</a>
    ${hasAdmin ? '' : nav('admin-account', '/dm/admin-account', 'Create the admin account')}
    ${signOut(ctx, user)}
  </nav>
  ${content}
</div>`;
}

function adminShell(ctx: Ctx, user: User, nav: Nav, content: Html): Html {
  return html`<div class="shell">
  <nav class="sidebar" aria-label="Main">
    <a class="brand" href="${ctx.url('/admin')}">
      ${iconPouch()}
      <span>Quartermaster</span>
    </a>
    <p class="campaign-name">Admin</p>
    ${nav('dashboard', '/admin', 'Dashboard')}
    ${nav('users', '/admin/users', 'Users')}
    ${nav('log', '/admin/log', 'Account log')}
    <div class="nav-rule"></div>
    ${nav('password', '/account/password', 'Change password')}
    <a class="nav-link" href="${ctx.url('/assets/srd-notices.txt')}" hx-boost="false">SRD licences</a>
    ${signOut(ctx, user)}
  </nav>
  ${content}
</div>`;
}

function playerShell(ctx: Ctx, data: Extract<Shell, { role: 'player' }>, nav: Nav, content: Html): Html {
  const { user, me, elsewhere } = data;
  const offers = me ? badge({ id: 'offer-badge', count: me.offers, inline: true, label: 'counter-offers waiting' }) : '';
  const loot = me ? badge({ id: 'loot-badge', count: me.loot, inline: true, label: 'loot to claim' }) : '';
  // A shared purse already pays for everyone's carts, so there's nothing to chip in on.
  const pools = me !== null && me.asking !== null;
  const asking = pools ? badge({ id: 'chip-in-badge', count: me.asking!, inline: true, label: 'carts to chip in on' }) : '';
  const replies = me ? badge({ id: 'reply-badge', count: me.replies, inline: true, label: 'new replies from the DM' }) : '';
  const purse = me ? pursePill({ coin: me.coin, party: me.party }) : '';
  return html`<div class="player-shell">
  <header class="topbar">
    <div class="topbar-left">
      <a class="brand" href="${ctx.url('/shop')}">${iconPouch()}<span>Quartermaster</span></a>
      <nav class="topnav" aria-label="Player">
        ${
          me
            ? html`${nav('shop', '/shop', 'Shops')}
        ${nav('pack', '/pack', 'My pack', offers)}
        ${me.packsOpen ? nav('party', '/party', 'Party') : ''}
        ${pools ? nav('chip-in', '/chip-in', 'Chip in', asking) : ''}
        ${nav('loot', '/loot', 'Loot', loot)}
        ${nav('history', '/history', 'History')}
        ${nav('requests', '/requests', 'Requests', replies)}`
            : ''
        }
        ${nav('campaigns', '/campaigns', 'Campaigns', badge({ id: 'campaigns-badge', count: elsewhere, inline: true, label: 'things waiting in your other campaigns' }))}
      </nav>
    </div>
    <div class="topbar-right">
      ${me ? html`<span class="muted-light">${me.character.name} <span class="small">· ${me.campaign}</span></span>
        ${purse}` : ''}
      <a class="link-light" href="${ctx.url('/account/password')}">Password</a>
      ${signOut(ctx, user, 'link-light', 'Sign out')}
    </div>
  </header>
  ${content}
  <footer class="muted small" style="padding:16px;text-align:center"><a href="${ctx.url('/assets/srd-notices.txt')}" download="srd-notices.txt" hx-boost="false">SRD licences</a></footer>
</div>`;
}

/** A full page: the shell for whoever is signed in (DM, admin, player or nobody) around `content`, and any toasts. */
export function renderLayout(ctx: Ctx, data: LayoutData, content: Html, title: string, active: string): Html {
  const { shell, flashes } = data;
  // The asset URLs carry their files' modified times, so a hash of them changes whenever one of the files does. The
  // qm-assets meta tag holds it, and app.js loads a page in full when a boosted link brings a different one.
  const assets = { css: ctx.asset('app.css'), htmx: ctx.asset('htmx-4.0.2.min.js'), js: ctx.asset('app.js') };
  const assetHash = createHash('md5').update([assets.css, assets.htmx, assets.js].join(' ')).digest('hex').slice(0, 12);
  // Three htmx settings every page relies on. allowEmptySwapAfterOOB: a deleted row's reply is only its out-of-band
  // badges and totals, and the nothing left over must still replace the row. hx-sync "queue last": of the requests one
  // element makes while its first is on its way, the latest is the one sent next (htmx would keep the earliest, leaving
  // a search on half-typed text). hx-headers: the CSRF token.
  const nav: Nav = (key, href, label, extra = '') =>
    html`<a class="nav-link" href="${ctx.url(href)}"${key === active ? raw(' aria-current="page"') : ''}>${label}${extra}</a>`;

  const body =
    shell.role === 'dm'
      ? dmShell(ctx, shell, nav, content)
      : shell.role === 'admin'
        ? adminShell(ctx, shell.user, nav, content)
        : shell.role === 'player'
          ? playerShell(ctx, shell, nav, content)
          : html`<div class="auth-shell">
  ${content}
</div>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="qm-assets" content="${assetHash}">
<meta name="htmx-config" content='{"allowEmptySwapAfterOOB": true}'>
<title>${title} · Quartermaster</title>
<link rel="stylesheet" href="${assets.css}">
<script src="${assets.htmx}"></script>
<script type="module" src="${assets.js}"></script>
</head>
<body hx-boost:inherited="true" hx-sync:inherited="queue last" hx-headers:inherited='{"X-CSRF-Token": "${ctx.csrfToken()}"}'>
${body}
<div id="toasts" class="toasts" aria-live="polite">${flashes.map((f) => html`<p class="toast toast-${f.kind}">${f.message}</p>`)}</div>
</body>
</html>
`;
}
