import { createHash } from 'node:crypto';
import { playerCharacter } from '../auth/guards.js';
import { currentUser } from '../auth/session.js';
import type { Ctx } from '../http/context.js';
import { attr, html, raw, type Html } from '../lib/html.js';
import { campaignNames, currentCampaign } from '../repo/campaigns.js';
import { counteredSaleCount, openRequestCount, pendingCartCount, pendingSaleCount, unseenReplyCount } from '../repo/counts.js';
import { lootClaimsWaiting, lootUnanswered } from '../repo/loot.js';
import { cartsAskingCount } from '../repo/pools.js';
import { sharesPurse, spendableCp } from '../repo/purse.js';
import type { User } from '../repo/types.js';
import { adminExists } from '../repo/users.js';
import { badge, iconPouch, pursePill } from './partials/common.js';

type Nav = (key: string, href: string, label: string, extra?: Html | '') => Html;

function signOut(ctx: Ctx, user: User, cls = 'nav-link nav-button', label?: string): Html {
  return html`<form method="post" action="${ctx.url('/logout')}">
      ${ctx.csrfField()}
      <button class="${cls}" type="submit">${label ?? `Sign out (${user.username})`}</button>
    </form>`;
}

async function dmShell(ctx: Ctx, user: User, nav: Nav, content: Html): Promise<Html> {
  const allCampaigns = await campaignNames(ctx);
  const here = await currentCampaign(ctx);
  const [carts, sales, requests, claims, hasAdmin] = await Promise.all([
    pendingCartCount(ctx),
    pendingSaleCount(ctx),
    openRequestCount(ctx),
    lootClaimsWaiting(ctx),
    adminExists(ctx),
  ]);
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
    ${nav('party', '/dm/party', 'Party & logins')}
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

async function playerShell(ctx: Ctx, user: User, nav: Nav, content: Html): Promise<Html> {
  const me = await playerCharacter(ctx, user);
  const offers = me ? badge({ id: 'offer-badge', count: await counteredSaleCount(ctx, Number(me.id)), inline: true, label: 'counter-offers waiting' }) : '';
  const loot = me ? badge({ id: 'loot-badge', count: await lootUnanswered(ctx, Number(me.id)), inline: true, label: 'loot to claim' }) : '';
  // A shared purse already pays for everyone's carts, so there's nothing to chip in on.
  const pools = me && !(await sharesPurse(ctx));
  const asking = pools ? badge({ id: 'chip-in-badge', count: await cartsAskingCount(ctx, Number(me.id)), inline: true, label: 'carts to chip in on' }) : '';
  const replies = me ? badge({ id: 'reply-badge', count: await unseenReplyCount(ctx, Number(me.id)), inline: true, label: 'new replies from the DM' }) : '';
  const purse = me ? pursePill({ coin: await spendableCp(ctx, me), party: await sharesPurse(ctx) }) : '';
  return html`<div class="player-shell">
  <header class="topbar">
    <div class="topbar-left">
      <a class="brand" href="${ctx.url('/shop')}">${iconPouch()}<span>Quartermaster</span></a>
      <nav class="topnav" aria-label="Player">
        ${nav('shop', '/shop', 'Shops')}
        ${nav('pack', '/pack', 'My pack', offers)}
        ${pools ? nav('chip-in', '/chip-in', 'Chip in', asking) : ''}
        ${nav('loot', '/loot', 'Loot', loot)}
        ${nav('history', '/history', 'History')}
        ${nav('requests', '/requests', 'Requests', replies)}
      </nav>
    </div>
    <div class="topbar-right">
      ${me ? html`<span class="muted-light">${me.name}</span>
        ${purse}` : ''}
      ${signOut(ctx, user, 'link-light', 'Sign out')}
    </div>
  </header>
  ${content}
  <footer class="muted small" style="padding:16px;text-align:center"><a href="${ctx.url('/assets/srd-notices.txt')}" download="srd-notices.txt" hx-boost="false">SRD licences</a></footer>
</div>`;
}

/** A full page: the shell for whoever is signed in (DM, admin, player or nobody) around `content`, and any toasts. */
export async function renderLayout(ctx: Ctx, content: Html, title: string, active: string): Promise<Html> {
  const user = await currentUser(ctx);
  // The asset URLs carry their files' modified times, so a hash of them changes whenever one of the files does. The
  // qm-assets meta tag holds it, and app.js loads a page in full when a boosted link brings a different one.
  const assets = { css: ctx.asset('app.css'), htmx: ctx.asset('htmx-2.0.4.min.js'), js: ctx.asset('app.js') };
  const assetHash = createHash('md5').update([assets.css, assets.htmx, assets.js].join(' ')).digest('hex').slice(0, 12);
  const nav: Nav = (key, href, label, extra = '') =>
    html`<a class="nav-link" href="${ctx.url(href)}"${key === active ? raw(' aria-current="page"') : ''}>${label}${extra}</a>`;

  let body: Html;
  if (user?.role === 'dm') body = await dmShell(ctx, user, nav, content);
  else if (user?.role === 'admin') body = adminShell(ctx, user, nav, content);
  else if (user) body = await playerShell(ctx, user, nav, content);
  else body = html`<div class="auth-shell">
  ${content}
</div>`;

  // Read the flashes last, so ones queued while drawing the page (none yet) still show.
  const flashes = ctx.takeFlashes();
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="qm-assets" content="${assetHash}">
<title>${title} · Quartermaster</title>
<link rel="stylesheet" href="${assets.css}">
<script src="${assets.htmx}"></script>
<script type="module" src="${assets.js}"></script>
</head>
<body hx-boost="true" hx-headers='{"X-CSRF-Token": "${ctx.csrfToken()}"}'>
${body}
<div id="toasts" class="toasts" aria-live="polite">${flashes.map((f) => html`<p class="toast toast-${f.kind}">${f.message}</p>`)}</div>
</body>
</html>
`;
}
