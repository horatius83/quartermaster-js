// Player requests: what players wrote to the DM, to reply to or close, and the ones lately closed.

import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { timeAgo } from '../../lib/text.js';
import { MAX_REQUEST_REPLY_CHARS, type RequestRow } from '../../repo/requests.js';

/** A request as the DM sees it: a reply box while it's open, else what they replied. */
export function requestCard(ctx: Ctx, request: RequestRow): Html {
  const open = request.status === 'open';
  const fid = `request-${Number(request.id)}`;
  const when = open ? 'sent ' + timeAgo(request.created_at) : 'closed ' + timeAgo(request.closed_at);
  const base = ctx.url(`/dm/requests/${Number(request.id)}`);
  return html`<article id="${fid}" class="card card-stack request-card">
  <div class="row-between" style="align-items:flex-start">
    <div>
      <h3 class="card-title" style="font-size:34px">${request.character_name}</h3>
      <div class="muted small">${when}</div>
    </div>
    <span class="status status-${open ? 'pending' : 'closed'}">${open ? 'Open' : request.dm_reply !== '' ? 'Answered' : 'Closed'}</span>
  </div>

  <p class="request-body" style="margin:0">${request.body}</p>

  ${
    open
      ? html`<form class="card-stack" hx-post="${base}/reply" hx-target="closest article" hx-swap="outerHTML">
      <label class="field" for="${fid}-reply"><span>Reply <span class="small">(shown to the player)</span></span>
        <textarea id="${fid}-reply" name="dm_reply" rows="3" maxlength="${MAX_REQUEST_REPLY_CHARS}" placeholder="The smith can have one ready by the next session…"></textarea>
      </label>
      <div class="actions">
        <button class="btn btn-primary" type="submit">Send reply</button>
        <button class="btn btn-ghost" type="button" hx-params="none"
          hx-post="${base}/close" hx-target="closest article" hx-swap="outerHTML">Close without reply</button>
      </div>
    </form>`
      : request.dm_reply !== ''
        ? html`<p class="notice notice-ok request-body" style="margin:0">You: ${request.dm_reply}</p>`
        : ''
  }
</article>`;
}

const cardGrid = (ctx: Ctx, requests: RequestRow[]) =>
  html`<div class="grid-cards" style="grid-template-columns:repeat(auto-fill,minmax(340px,1fr));align-items:start">
    ${join(requests.map((r) => requestCard(ctx, r)))}
  </div>`;

export function dmRequestsView(ctx: Ctx, p: { open: RequestRow[]; recent: RequestRow[] }): Html {
  return html`<main class="main">
  <header>
    <h1 class="page-title">Player requests</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">Players write to you here from their <em>Requests</em> page: an item they’re hunting for, a question, a comment. Reply to answer them, which closes the request and shows your reply to the player, or close it without a reply once it’s dealt with.</p>
  </header>

  ${p.open.length ? '' : html`<div class="card empty">No requests are waiting.</div>`}
  ${cardGrid(ctx, p.open)}

  ${
    p.recent.length
      ? html`<h2 class="section-title">Recently closed</h2>
    ${cardGrid(ctx, p.recent)}`
      : ''
  }
</main>`;
}
