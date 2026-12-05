import type { Ctx } from '../../http/context.js';
import { html, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import type { CharacterWithLoad } from '../../repo/characters.js';

type Old = Record<string, string | string[]>;

/** One character's row: their login, purse, a form to set or reset the password, and Pack / Remove. */
export function partyRow(ctx: Ctx, c: CharacterWithLoad, shared: boolean): Html {
  const id = Number(c.id);
  return html`<tr id="party-${id}">
  <td>
    <div class="item-name">${c.name}</div>
    <div class="muted small">${c.class_label || '—'}</div>
  </td>
  <td>${c.username ? c.username : html`<span class="muted">none</span>`}</td>
  <td class="nowrap">${shared ? html`<span class="muted">party purse</span>` : coins(Number(c.coin_cp))}</td>
  <td>
    <form class="move-form" hx-post="${ctx.url(`/dm/party/${id}/password`)}" hx-target="#party-${id}" hx-swap="outerHTML">
      ${
        c.username
          ? ''
          : html`<label class="visually-hidden" for="u-${id}">Username for ${c.name}</label>
        <input class="input-sm" style="width:130px" id="u-${id}" name="username" placeholder="username" autocomplete="off">`
      }
      <label class="visually-hidden" for="p-${id}">New password for ${c.name}</label>
      <input class="input-sm" style="width:140px" id="p-${id}" name="password" placeholder="new password" minlength="6" autocomplete="off">
      <button class="btn" type="submit">${c.username ? 'Reset' : 'Create login'}</button>
    </form>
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

export function partyView(ctx: Ctx, opts: { characters: CharacterWithLoad[]; shared: boolean; old: Old }): Html {
  const { characters, shared, old } = opts;
  return html`<main class="main">
  <header>
    <h1 class="page-title">Party &amp; logins</h1>
    <p class="muted" style="margin:6px 0 0;max-width:640px">Each player signs in with their own username and sees only their character’s pack and the shops you open to them.</p>
  </header>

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
</main>`;
}
