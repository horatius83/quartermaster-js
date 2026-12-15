import { STAFF_PASSWORD_MIN } from '../auth/passwords.js';
import type { Ctx, Flash } from '../http/context.js';
import { attr, html, type Html } from '../lib/html.js';
import { CAMPAIGN_RULESETS } from '../repo/campaigns.js';
import { iconPouch } from './partials/common.js';

type Old = Record<string, string | string[]>;

function oldStr(old: Old, key: string): string {
  const v = old[key];
  return typeof v === 'string' ? v : '';
}

export function loginView(ctx: Ctx, opts: { error: string | null; username: string }): Html {
  return html`<main class="auth-card">
  <div class="brand">${iconPouch()}<span>Quartermaster</span></div>
  <form class="card card-stack" method="post" action="${ctx.url('/login')}" hx-boost="false">
    ${ctx.csrfField()}
    <h1 class="section-title">Sign in</h1>
    ${opts.error ? html`<p class="notice notice-err" role="alert">${opts.error}</p>` : ''}
    <label class="field">Username
      <input name="username" value="${opts.username}" autocomplete="username" required autofocus>
    </label>
    <label class="field">Password
      <input type="password" name="password" autocomplete="current-password" required>
    </label>
    <button class="btn btn-primary btn-big" type="submit">Open the ledger</button>
    <p class="muted small" style="margin:0">Players: your DM sets up your login.</p>
  </form>
</main>`;
}

/** The system picker, for setup and new campaigns. */
export function rulesetOptions(selected = ''): Html[] {
  return Object.entries(CAMPAIGN_RULESETS).map(([value, label]) => html`<option value="${value}"${attr('selected', selected === value)}>${label}</option>`);
}

export function setupView(ctx: Ctx, opts: { errors: Flash[]; old: Old }): Html {
  const { errors, old } = opts;
  return html`<main class="auth-card">
  <div class="brand">${iconPouch()}<span>Quartermaster</span></div>
  <form class="card card-stack" method="post" action="${ctx.url('/setup')}" hx-boost="false">
    ${ctx.csrfField()}
    <h1 class="section-title">First, the Dungeon Master</h1>
    <p class="muted" style="margin:0">Create the DM account and name your first campaign. You’ll add players and their logins next.</p>
    ${errors.map((f) => html`<p class="notice notice-err" role="alert">${f.message}</p>`)}
    <label class="field">DM username
      <input name="username" autocomplete="username" required autofocus maxlength="50" value="${oldStr(old, 'username')}">
    </label>
    <label class="field">Password (${STAFF_PASSWORD_MIN}+ characters)
      <input type="password" name="password" autocomplete="new-password" required minlength="${STAFF_PASSWORD_MIN}">
    </label>
    <label class="field">Campaign name
      <input name="campaign" required maxlength="100" placeholder="e.g. Curse of the Sunken Crown" value="${oldStr(old, 'campaign')}">
    </label>
    <label class="field">System <span class="small">(can’t be changed later)</span>
      <select name="ruleset">${rulesetOptions(oldStr(old, 'ruleset'))}</select>
    </label>
    <button class="btn btn-primary btn-big" type="submit">Create DM account</button>
  </form>
</main>`;
}

/** Change your own password. `player` puts it in the player pages' frame. */
export function passwordView(ctx: Ctx, min: number = STAFF_PASSWORD_MIN, player = false): Html {
  const page = html`<main class="main">
  <header>
    <h1 class="page-title">Change password</h1>
    <p class="muted" style="margin:6px 0 0;max-width:640px">You stay signed in here. Anywhere else you’re signed in will need the new password.</p>
  </header>

  <form class="card card-stack" method="post" action="${ctx.url('/account/password')}" style="max-width:520px">
    ${ctx.csrfField()}
    <label class="field">Current password
      <input name="current_password" type="password" required autocomplete="current-password">
    </label>
    <label class="field">New password (${min}+ characters)
      <input name="new_password" type="password" required minlength="${min}" autocomplete="new-password">
    </label>
    <label class="field">New password again
      <input name="confirm_password" type="password" required minlength="${min}" autocomplete="new-password">
    </label>
    <button class="btn btn-primary" type="submit">Change password</button>
  </form>
</main>`;
  return player ? html`<div class="player-main">
  ${page}
</div>` : page;
}
