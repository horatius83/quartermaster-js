// The player's campaigns: the characters they play, one in each, which one they're playing now, and asking to join
// another campaign with its join code.

import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { timeAgo } from '../../lib/text.js';
import type { LoginCharacter } from '../../repo/characters.js';
import { MAX_PENDING_JOINS, type OwnJoinRequest } from '../../repo/joins.js';

type Old = Record<string, string | string[]>;

function oldStr(old: Old, key: string): string {
  const v = old[key];
  return typeof v === 'string' ? v : '';
}

function dmOf(dmName: string | null): string {
  return dmName !== null ? `run by ${dmName}` : 'with no DM';
}

function characterRow(ctx: Ctx, c: LoginCharacter, playing: boolean, waiting: number): Html {
  return html`<tr>
          <td>
            <div class="item-name">${c.name}${
              !playing && waiting > 0 ? html` <span class="badge">${waiting}<span class="visually-hidden"> waiting on them</span></span>` : ''
            }</div>
            <div class="muted small">${c.class_label || '—'}</div>
          </td>
          <td>${c.campaign_name} <span class="muted small">${dmOf(c.dm_name)}</span></td>
          <td class="right nowrap">
            ${
              playing
                ? html`<span class="status status-approved">Playing now</span>`
                : html`<form method="post" action="${ctx.url('/campaigns/switch')}">
              ${ctx.csrfField()}
              <input type="hidden" name="campaign_id" value="${Number(c.campaign_id)}">
              <button class="btn" type="submit">Play ${c.name}</button>
            </form>`
            }
          </td>
        </tr>`;
}

function joinItem(ctx: Ctx, r: OwnJoinRequest): Html {
  const waiting = r.status === 'pending';
  return html`<li class="request-item" style="padding:12px 0">
          <div class="row-between" style="align-items:flex-start">
            <span><strong>${r.campaign_name}</strong> <span class="muted small">${dmOf(r.dm_name)} · as ${r.character_name} · sent ${timeAgo(r.created_at)}</span></span>
            <span class="status status-${waiting ? 'pending' : 'declined'}">${waiting ? 'Waiting on DM' : 'Declined'}</span>
          </div>
          ${r.note !== '' ? html`<p class="request-body muted small" style="margin:6px 0 0">${r.note}</p>` : ''}
          <form method="post" action="${ctx.url(`/campaigns/join/${Number(r.id)}/withdraw`)}" style="margin-top:4px">
            ${ctx.csrfField()}
            <button class="link-btn" type="submit">${waiting ? 'Withdraw request' : 'Dismiss'}</button>
          </form>
        </li>`;
}

export function playerCampaignsView(
  ctx: Ctx,
  p: { characters: LoginCharacter[]; waiting: Map<number, number>; playing: number | null; requests: OwnJoinRequest[]; old: Old },
): Html {
  const waiting = p.requests.filter((r) => r.status === 'pending').length;
  return html`<div class="player-main">
  <main class="main">
    <header class="page-head">
      <div>
        <h1 class="page-title">Your campaigns</h1>
        <p class="muted" style="margin:6px 0 0;max-width:640px">You play one character in each campaign you’re in. Pick which one to play; the shops, your pack and the rest follow. A number by another character counts the counter-offers, replies from the DM and loot waiting on them.</p>
      </div>
    </header>

    ${
      p.characters.length
        ? html`<div class="table-wrap" style="max-width:860px">
      <table class="ledger">
        <caption>Your characters</caption>
        <thead><tr><th>Character</th><th>Campaign</th><th class="right"></th></tr></thead>
        <tbody>
        ${join(p.characters.map((c) => characterRow(ctx, c, Number(c.campaign_id) === p.playing, p.waiting.get(Number(c.id)) ?? 0)))}
        </tbody>
      </table>
    </div>`
        : html`<p class="notice notice-warn" style="max-width:720px">You’re not in a campaign yet. Ask a DM for their campaign’s join code, and ask to join below.</p>`
    }

    <section class="card card-stack" aria-labelledby="join-h" style="max-width:720px">
      <h2 id="join-h" class="card-title">Join another campaign</h2>
      ${
        waiting >= MAX_PENDING_JOINS
          ? html`<p class="notice notice-warn" style="margin:0">You’re waiting to hear from ${waiting} campaigns. Withdraw a request, or wait for an answer, before asking another.</p>`
          : html`<form class="card-stack" method="post" action="${ctx.url('/campaigns/join')}">
        ${ctx.csrfField()}
        <div class="form-row">
          <label class="field mid">Join code
            <input name="code" required maxlength="20" autocomplete="off" placeholder="ABCD-EFGH" value="${oldStr(p.old, 'code')}">
          </label>
          <label class="field grow">Your character’s name
            <input name="character_name" required maxlength="100" placeholder="e.g. Bryn Ashvale" value="${oldStr(p.old, 'character_name')}">
          </label>
        </div>
        <label class="field">A note for the DM (optional)
          <textarea name="note" rows="2" maxlength="500" placeholder="Who you are, what you’d like to play">${oldStr(p.old, 'note')}</textarea>
        </label>
        <p class="muted small" style="margin:0">The campaign’s DM gets the code from their Party &amp; logins page. They see your username, the name and the note, and let you in or not.</p>
        <div class="actions">
          <button class="btn btn-primary" type="submit">Ask to join</button>
        </div>
      </form>`
      }
    </section>

    ${
      p.requests.length
        ? html`<h2 class="section-title">Your requests to join</h2>
      <ul class="list-plain card" style="padding:0 18px;max-width:720px" id="join-requests">
        ${join(p.requests.map((r) => joinItem(ctx, r)))}
      </ul>`
        : ''
    }
  </main>
</div>`;
}
