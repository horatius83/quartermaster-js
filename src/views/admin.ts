import { STAFF_PASSWORD_MIN } from '../auth/passwords.js';
import type { Ctx } from '../http/context.js';
import { attr, html, type Html } from '../lib/html.js';
import { numberFormat } from '../lib/money.js';
import { timeAgo } from '../lib/text.js';
import type { Role } from '../repo/types.js';

type Old = Record<string, string | string[]>;

function oldStr(old: Old, key: string, fallback = ''): string {
  const v = old[key];
  return typeof v === 'string' ? v : fallback;
}

export interface InstallCounts {
  dms: number;
  players: number;
  campaigns: number;
  items: number;
}

export function adminDashboardView(ctx: Ctx, counts: InstallCounts): Html {
  return html`<main class="main">
  <header>
    <h1 class="page-title">Dashboard</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">The whole install at a glance, and the SRD items each system’s catalog can start from.</p>
  </header>

  <section class="grid-stats" aria-label="At a glance">
    <div class="card stat"><div class="stat-value">${Number(counts.dms)}</div><div class="muted">DMs</div></div>
    <div class="card stat"><div class="stat-value">${Number(counts.players)}</div><div class="muted">Player logins</div></div>
    <div class="card stat"><div class="stat-value">${Number(counts.campaigns)}</div><div class="muted">Campaigns</div></div>
    <div class="card stat"><div class="stat-value">${numberFormat(Number(counts.items))}</div><div class="muted">Catalog items</div></div>
  </section>

  <section class="card-stack" aria-labelledby="srd-h">
    <h2 id="srd-h" class="section-title">SRD items</h2>
    <p class="card card-dashed" style="margin:0;max-width:680px">Loading each system’s SRD gear and magic items hasn’t been ported to the new app yet. Until it is, the PHP app can load them into a shared database, or DMs can add items to their catalogs by hand.</p>
  </section>
</main>`;
}

export interface UserRow {
  id: number;
  username: string;
  role: Role;
  created_at: string;
  character_name: string | null;
  campaign_name: string | null;
  dm_name: string | null;
}

export interface CampaignOwnerRow {
  id: number;
  name: string;
  owner_user_id: number | null;
  character_count: number;
}

const ROLE_LABELS: Record<string, string> = { admin: 'Admin', dm: 'DM', player: 'Player' };

function userRow(ctx: Ctx, u: UserRow, me: number, runs: string[]): Html {
  const id = Number(u.id);
  const isMe = id === me;
  let playsIn: Html | string;
  if (u.role === 'dm') {
    playsIn = runs.length ? runs.join(', ') : html`<span class="muted">No campaigns yet</span>`;
  } else if (u.role === 'player') {
    playsIn =
      u.character_name !== null
        ? html`${u.character_name} <span class="muted small">in ${u.campaign_name}${u.dm_name !== null ? ` (DM ${u.dm_name})` : ''}</span>`
        : html`<span class="muted">No character</span>`;
  } else {
    playsIn = html`<span class="muted">—</span>`;
  }
  const confirm =
    u.role === 'dm'
      ? `Delete ${u.username}? This only works once their campaigns have no characters or stores; their empty campaigns go too.`
      : u.role === 'player'
        ? `Delete ${u.username}? ${u.character_name !== null ? `${u.character_name} stays in the party without a login.` : ''}`.trim()
        : `Delete the admin login ${u.username}?`;
  return html`<tr id="user-${id}">
            <td><span class="item-name">${u.username}</span>${isMe ? html` <span class="muted small">(you)</span>` : ''}</td>
            <td class="nowrap">${ROLE_LABELS[u.role] ?? u.role}</td>
            <td>${playsIn}</td>
            <td class="nowrap muted">${u.created_at.slice(0, 10)}</td>
            <td class="right nowrap">
              ${
                u.role === 'dm'
                  ? html`<form class="move-form" method="post" action="${ctx.url(`/admin/users/${id}/password`)}" style="display:inline-flex">
                  ${ctx.csrfField()}
                  <label class="visually-hidden" for="pw-${id}">New password for ${u.username}</label>
                  <input class="input-sm" style="width:140px" id="pw-${id}" name="password" type="text" placeholder="new password" required minlength="${STAFF_PASSWORD_MIN}" autocomplete="off">
                  <button class="btn" type="submit">Reset password</button>
                </form>`
                  : ''
              }
              ${
                isMe
                  ? ''
                  : html`<form method="post" action="${ctx.url(`/admin/users/${id}/delete`)}" style="display:inline" hx-confirm="${confirm}">
                  ${ctx.csrfField()}
                  <button class="link-btn danger" type="submit" aria-label="Delete ${u.username}">Delete</button>
                </form>`
              }
            </td>
          </tr>`;
}

export function adminUsersView(
  ctx: Ctx,
  opts: { users: UserRow[]; campaigns: CampaignOwnerRow[]; me: number; old: Old },
): Html {
  const { users, campaigns, me, old } = opts;
  const byOwner = new Map<number, string[]>();
  for (const c of campaigns) {
    const owner = Number(c.owner_user_id);
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), c.name]);
  }
  const dms = users.filter((u) => u.role === 'dm');
  const role = oldStr(old, 'role', 'dm');
  return html`<main class="main">
  <header>
    <h1 class="page-title">Users</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">Every login, and what it does. Add a DM here and they can sign in and start their own campaigns; each DM sees only theirs. Players are added by their DM under <em>Party &amp; logins</em>, with a character. Every login added or deleted is written to the <a href="${ctx.url('/admin/log')}">account log</a>.</p>
  </header>

  <form class="card card-dashed card-stack" method="post" action="${ctx.url('/admin/users')}">
    ${ctx.csrfField()}
    <h2 class="section-title" style="font-size:28px">Add a login</h2>
    <div class="form-row">
      <label class="field mid">Username
        <input name="username" required maxlength="50" autocomplete="off" value="${oldStr(old, 'username')}">
      </label>
      <label class="field mid">Password (${STAFF_PASSWORD_MIN}+ characters)
        <input name="password" type="text" required minlength="${STAFF_PASSWORD_MIN}" autocomplete="off">
      </label>
      <label class="field mid">Role
        <select name="role">
          <option value="dm"${attr('selected', role === 'dm')}>Dungeon Master</option>
          <option value="admin"${attr('selected', role === 'admin')}>Admin</option>
        </select>
      </label>
      <button class="btn btn-primary" type="submit">Add login</button>
    </div>
  </form>

  <div class="table-wrap">
    <table class="ledger">
      <caption>All logins</caption>
      <thead><tr><th>Username</th><th>Role</th><th>Plays in / runs</th><th>Added</th><th class="right">Actions</th></tr></thead>
      <tbody>
        ${users.map((u) => userRow(ctx, u, me, byOwner.get(Number(u.id)) ?? []))}
      </tbody>
    </table>
  </div>

  <div class="table-wrap">
    <table class="ledger">
      <caption>Campaigns</caption>
      <thead><tr><th>Campaign</th><th>Party</th><th>Run by</th></tr></thead>
      <tbody>
        ${campaigns.map((c) => {
          const id = Number(c.id);
          const count = Number(c.character_count);
          return html`<tr id="campaign-${id}">
            <td class="item-name">${c.name}</td>
            <td class="nowrap">${count} ${count === 1 ? 'adventurer' : 'adventurers'}</td>
            <td>
              <form class="move-form" method="post" action="${ctx.url(`/admin/campaigns/${id}/owner`)}">
                ${ctx.csrfField()}
                <label class="visually-hidden" for="owner-${id}">DM running ${c.name}</label>
                <select id="owner-${id}" name="owner_user_id">
                  ${c.owner_user_id === null ? html`<option value="" selected>No DM</option>` : ''}
                  ${dms.map((dm) => html`<option value="${Number(dm.id)}"${attr('selected', Number(dm.id) === Number(c.owner_user_id))}>${dm.username}</option>`)}
                </select>
                <button class="btn" type="submit">Hand over</button>
              </form>
            </td>
          </tr>`;
        })}
        ${campaigns.length ? '' : html`<tr><td colspan="3" class="empty">No campaigns yet.</td></tr>`}
      </tbody>
    </table>
  </div>
  <p class="muted small" style="margin:0">Handing over a campaign moves its party, stores, carts and history to the other DM. The DM who had it no longer sees it.</p>
</main>`;
}

export interface UserLogRow {
  id: number;
  actor_name: string;
  action: string;
  username: string;
  role: string;
  detail: string;
  created_at: string;
}

const LOG_ROLES: Record<string, string> = { admin: 'admin', dm: 'DM', player: 'player' };
const LOG_ACTIONS: Record<string, [string, string]> = {
  create: ['Added', 'delta-up'],
  delete: ['Deleted', 'delta-down'],
  move: ['Handed a campaign to', 'delta-up'],
  password: ['New password for', ''],
  lockout: ['Too many wrong passwords for', 'delta-down'],
};

/** Account log rows, and a "Show older" row that fetches the next page in its place. */
export function adminLogRows(ctx: Ctx, rows: UserLogRow[], hasMore: boolean): Html {
  const older = hasMore ? ctx.url(`/admin/log?before=${Number(rows[rows.length - 1]!.id)}`) : '';
  return html`${rows.map((l) => {
    let [label, cls] = LOG_ACTIONS[l.action] ?? [l.action, ''];
    if (l.action === 'lockout' && l.username === '') {
      label = 'Too many wrong passwords from one address'; // guesses across many names
    }
    return html`
  <tr>
    <td class="nowrap" title="${l.created_at} UTC">${timeAgo(l.created_at)}</td>
    <td>
      <span class="delta ${cls}">${label}</span>
      ${LOG_ROLES[l.role] ?? l.role} <span class="item-name">${l.username}</span>
      ${l.detail !== '' ? html`<div class="muted small">${l.detail}</div>` : ''}
    </td>
    <td class="muted">${l.actor_name !== '' ? l.actor_name : '—'}</td>
  </tr>`;
  })}${
    hasMore
      ? html`
  <tr id="log-more">
    <td colspan="3" class="empty">
      <a class="btn btn-ghost" href="${older}" hx-get="${older}" hx-target="#log-more" hx-swap="outerHTML">Show older</a>
    </td>
  </tr>`
      : ''
  }`;
}

export function adminLogView(ctx: Ctx, rows: UserLogRow[], hasMore: boolean): Html {
  return html`<main class="main">
  <header>
    <h1 class="page-title">Account log</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">Every login added or deleted, every password changed or reset, every campaign handed to another DM, and who did it, newest first. That includes what DMs do to their players’ logins. Passwords themselves are never recorded.</p>
  </header>

  <div class="table-wrap">
    <table class="ledger">
      <thead><tr><th>When</th><th>What happened</th><th>By</th></tr></thead>
      <tbody>
        ${adminLogRows(ctx, rows, hasMore)}
        ${rows.length ? '' : html`<tr><td colspan="3" class="empty">No logins have been added or deleted yet.</td></tr>`}
      </tbody>
    </table>
  </div>
</main>`;
}

export function createFirstAdminView(ctx: Ctx, old: Old): Html {
  return html`<main class="main">
  <header>
    <h1 class="page-title">Create the admin account</h1>
    <p class="muted" style="margin:6px 0 0;max-width:640px">The admin is a separate login that adds and deletes DMs and other logins, and keeps a log of every change. It doesn’t run campaigns, so you keep this DM login for your games. Once the admin exists, this page closes.</p>
  </header>

  <form class="card card-stack" method="post" action="${ctx.url('/dm/admin-account')}" style="max-width:520px">
    ${ctx.csrfField()}
    <label class="field">Admin username
      <input name="username" required maxlength="50" autocomplete="off" value="${oldStr(old, 'username')}">
    </label>
    <label class="field">Admin password (${STAFF_PASSWORD_MIN}+ characters)
      <input name="password" type="password" required minlength="${STAFF_PASSWORD_MIN}" autocomplete="new-password">
    </label>
    <button class="btn btn-primary" type="submit">Create admin account</button>
  </form>
</main>`;
}
