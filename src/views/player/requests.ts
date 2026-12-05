// The player's requests to the DM, and the box to write a new one.

import type { Ctx } from '../../http/context.js';
import { html, join, raw, type Html } from '../../lib/html.js';
import { timeAgo } from '../../lib/text.js';
import { MAX_OPEN_REQUESTS, MAX_REQUEST_CHARS, type RequestRow } from '../../repo/requests.js';
import type { Character } from '../../repo/types.js';

function requestItem(ctx: Ctx, r: RequestRow): Html {
  const open = r.status === 'open';
  const label = open ? 'Waiting on DM' : r.dm_reply !== '' ? 'Answered' : 'Closed';
  const fresh = !open && r.dm_reply !== '' && r.reply_seen_at === null;
  return html`<li class="request-item" style="padding:12px 0">
            <div class="row-between" style="align-items:flex-start">
              <span class="muted small">Sent ${timeAgo(r.created_at)}${open ? '' : ` · closed ${timeAgo(r.closed_at)}`}</span>
              <span>${fresh ? raw('<span class="badge">New</span> ') : ''}<span class="status status-${open ? 'pending' : 'closed'}">${label}</span></span>
            </div>
            <p class="request-body" style="margin:6px 0 0">${r.body}</p>
            ${r.dm_reply !== '' ? html`<p class="notice notice-ok request-body" style="margin:8px 0 0">DM: ${r.dm_reply}</p>` : ''}
            ${
              open
                ? html`<form method="post" action="${ctx.url(`/requests/${Number(r.id)}/withdraw`)}" style="margin-top:4px">
                ${ctx.csrfField()}
                <button class="link-btn" type="submit">Withdraw request</button>
              </form>`
                : ''
            }
          </li>`;
}

export function playerRequestsView(ctx: Ctx, p: { char: Character; requests: RequestRow[]; openCount: number; draft: string }): Html {
  return html`<div class="player-main">
  <main class="main">
    <header class="page-head">
      <div>
        <p class="muted" style="margin:0">${p.char.class_label}</p>
        <h1 class="page-title">Requests to the DM</h1>
      </div>
    </header>

    <section class="card card-stack" aria-labelledby="new-request-h" style="max-width:720px">
      <h2 id="new-request-h" class="card-title">Write to your DM</h2>
      ${
        p.openCount >= MAX_OPEN_REQUESTS
          ? html`<p class="notice notice-warn" style="margin:0">You have ${p.openCount} requests waiting on your DM. Withdraw one, or wait for an answer, before sending more.</p>`
          : html`<form class="card-stack" method="post" action="${ctx.url('/requests')}">
          ${ctx.csrfField()}
          <label class="field" for="request-body">Your request or comment
            <textarea id="request-body" name="body" rows="5" maxlength="${MAX_REQUEST_CHARS}" required
              placeholder="Could the blacksmith in Millbrook make me a silvered longsword?">${p.draft}</textarea>
          </label>
          <p class="muted small" style="margin:0">Ask for something a shop doesn’t stock, ask a question, or just leave a comment. Only your DM sees it.</p>
          <div class="actions">
            <button class="btn btn-primary" type="submit">Send to the DM</button>
          </div>
        </form>`
      }
    </section>

    ${
      p.requests.length
        ? html`<h2 class="section-title">Your requests</h2>
      <ul class="list-plain card" style="padding:0 18px;max-width:720px" id="requests">
        ${join(p.requests.map((r) => requestItem(ctx, r)))}
      </ul>`
        : ''
    }
  </main>
</div>`;
}
