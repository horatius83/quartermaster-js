import type { Ctx } from '../../http/context.js';
import { html, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { timeAgo } from '../../lib/text.js';
import type { CharacterWithLoad } from '../../repo/characters.js';
import { formatJoinCode, type JoinRequest } from '../../repo/joins.js';

type Old = Record<string, string | string[]>;

/** One character's row: their login, purse, a form to set or reset the password, and Pack / Remove. */
export function partyRow(ctx: Ctx, c: CharacterWithLoad, shared: boolean): Html {
  const id = Number(c.id);
  return html`<tr id="party-${id}">
  <td>
    <div class="item-name">${c.name}</div>
    <div class="muted small">${c.class_label || '—'}</div>
  </td>
  <td>${
    c.username
      ? html`${c.username}${
          Number(c.other_campaigns) > 0
            ? html`<div class="muted small">also in ${Number(c.other_campaigns)} other campaign${Number(c.other_campaigns) === 1 ? '' : 's'}</div>`
            : ''
        }`
      : html`<span class="muted">none</span>`
  }</td>
  <td class="nowrap">${shared ? html`<span class="muted">party purse</span>` : coins(Number(c.coin_cp))}</td>
  <td>
    ${
      Number(c.other_dm_campaigns) > 0
        ? html`<span class="muted small">Plays for another DM too, so only they or the admin can change it.</span>`
        : html`<form class="move-form" hx-post="${ctx.url(`/dm/party/${id}/password`)}" hx-target="#party-${id}" hx-swap="outerHTML">
      ${
        c.username
          ? ''
          : html`<label class="visually-hidden" for="u-${id}">Username for ${c.name}</label>
        <input class="input-sm" style="width:130px" id="u-${id}" name="username" placeholder="username" autocomplete="off">`
      }
      <label class="visually-hidden" for="p-${id}">New password for ${c.name}</label>
      <input class="input-sm" style="width:140px" id="p-${id}" name="password" placeholder="new password" minlength="6" autocomplete="off">
      <button class="btn" type="submit">${c.username ? 'Reset' : 'Create login'}</button>
    </form>`
    }
  </td>
  <td class="right nowrap">
    <a class="link-btn" href="${ctx.url(`/dm/inventory/${id}`)}">Pack</a>
    <button class="link-btn danger" type="button"
      hx-post="${ctx.url(`/dm/party/${id}/delete`)}"
      hx-target="#party-${id}" hx-swap="outerHTML swap:300ms"
      hx-confirm="Remove ${c.name} and everything in their pack? This can’t be undone.">Remove</button>
  </td>
</tr>`;
}

function oldStr(old: Old, key: string, fallback = ''): string {
  const v = old[key];
  return typeof v === 'string' ? v : fallback;
}

/** The campaign's join code, and the button for a new one. */
function joinCodeCard(ctx: Ctx, code: string): Html {
  return html`<section class="card card-stack" aria-labelledby="join-code-h">
    <h2 id="join-code-h" class="card-title">Join code</h2>
    <p style="margin:0"><strong class="join-code" style="font-size:24px;letter-spacing:2px">${formatJoinCode(code)}</strong></p>
    <p class="muted small" style="margin:0">A player who already has a login, from another campaign, asks to join this one with this code, and you let them in below. Give a new player a login with the form instead.</p>
    <form method="post" action="${ctx.url('/dm/party/join-code')}"
      hx-confirm="Make a new join code? The old one stops working, but requests already sent stay.">
      ${ctx.csrfField()}
      <button class="link-btn" type="submit">Make a new code</button>
    </form>
  </section>`;
}

/** A player asking to join, with the character's name, class and carrying capacity to let them in with. */
function joinRequestCard(ctx: Ctx, r: JoinRequest): Html {
  const id = Number(r.id);
  return html`<li class="request-item" style="padding:12px 0" id="join-${id}">
      <div class="row-between" style="align-items:flex-start">
        <span><strong>${r.username}</strong> <span class="muted small">asked ${timeAgo(r.created_at)}</span></span>
        <span class="status status-pending">Asking to join</span>
      </div>
      ${r.note !== '' ? html`<p class="request-body" style="margin:6px 0 0">${r.note}</p>` : ''}
      <form class="form-row" method="post" action="${ctx.url(`/dm/party/joins/${id}/accept`)}" style="margin-top:8px">
        ${ctx.csrfField()}
        <label class="field grow">Character name
          <input name="name" required maxlength="100" value="${r.character_name}">
        </label>
        <label class="field mid">Class &amp; level
          <input name="class_label" maxlength="100" placeholder="Fighter 5">
        </label>
        <label class="field tiny">Carry (lb)
          <input name="carry_capacity" type="number" min="0" step="1" value="150">
        </label>
        <button class="btn btn-primary" type="submit">Let them in</button>
      </form>
      <form method="post" action="${ctx.url(`/dm/party/joins/${id}/decline`)}" style="margin-top:4px">
        ${ctx.csrfField()}
        <button class="link-btn danger" type="submit">Decline</button>
      </form>
    </li>`;
}

export function partyView(
  ctx: Ctx,
  opts: { characters: CharacterWithLoad[]; shared: boolean; old: Old; joinCode: string; joins: JoinRequest[] },
): Html {
  const { characters, shared, old, joinCode, joins } = opts;
  return html`<main class="main">
  <header>
    <h1 class="page-title">Party &amp; logins</h1>
    <p class="muted" style="margin:6px 0 0;max-width:640px">Each player signs in with their own username and sees only their character’s pack and the shops you open to them. One login can play a character in each of several campaigns.</p>
  </header>

  ${
    joins.length
      ? html`<section aria-labelledby="joins-h">
    <h2 id="joins-h" class="section-title">Asking to join</h2>
    <ul class="list-plain card" style="padding:0 18px;max-width:860px" id="join-requests">
      ${joins.map((r) => joinRequestCard(ctx, r))}
    </ul>
  </section>`
      : ''
  }

  <form class="card card-dashed card-stack" method="post" action="${ctx.url('/dm/party')}">
    ${ctx.csrfField()}
    <h2 class="section-title" style="font-size:28px">Add an adventurer</h2>
    <div class="form-row">
      <label class="field grow">Character name
        <input name="name" required maxlength="100" placeholder="e.g. Bryn Ashvale" value="${oldStr(old, 'name')}">
      </label>
      <label class="field mid">Class &amp; level
        <input name="class_label" maxlength="100" placeholder="Fighter 5" value="${oldStr(old, 'class_label')}">
      </label>
      <label class="field tiny">Carry (lb)
        <input name="carry_capacity" type="number" min="0" step="1" value="${oldStr(old, 'carry_capacity', '150')}">
      </label>
    </div>
    <div class="form-row">
      <label class="field mid">Player username
        <input name="username" maxlength="50" autocomplete="off" placeholder="Leave blank for an NPC or hireling" value="${oldStr(old, 'username')}">
      </label>
      <label class="field mid">Temporary password
        <input name="password" type="text" minlength="6" autocomplete="off">
      </label>
      <button class="btn btn-primary" type="submit">Add to party</button>
    </div>
  </form>

  <div class="table-wrap">
    <table class="ledger">
      <caption>The party</caption>
      <thead>
        <tr><th>Character</th><th>Login</th><th>Purse</th><th>Set / reset password</th><th class="right">Actions</th></tr>
      </thead>
      <tbody>
        ${characters.map((c) => partyRow(ctx, c, shared))}
        ${characters.length ? '' : html`<tr><td colspan="5" class="empty">No one has joined yet.</td></tr>`}
      </tbody>
    </table>
  </div>

  ${joinCodeCard(ctx, joinCode)}
</main>`;
}
