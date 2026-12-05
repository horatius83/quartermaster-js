// Players send the DM requests and comments from their Requests page. The DM replies, which closes the request and
// shows the reply to the player, or closes it without one.

import { requireDm, requirePlayer } from '../auth/guards.js';
import { currentUser } from '../auth/session.js';
import type { Ctx } from '../http/context.js';
import { html } from '../lib/html.js';
import { now } from '../lib/text.js';
import { currentCampaign } from '../repo/campaigns.js';
import { openRequestCount } from '../repo/counts.js';
import {
  MAX_OPEN_REQUESTS,
  MAX_REQUEST_CHARS,
  MAX_REQUEST_REPLY_CHARS,
  openRequestCountOf,
  REQUESTS_SHOWN,
  requestDetail,
  requestList,
  type RequestRow,
} from '../repo/requests.js';
import { requestCard, dmRequestsView } from '../views/dm/requests.js';
import { badge } from '../views/partials/common.js';
import { playerRequestsView } from '../views/player/requests.js';

export async function dmRequests(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const view = dmRequestsView(ctx, {
    open: await requestList(ctx, "r.status = 'open'"),
    recent: await requestList(ctx, "r.status = 'closed'", [], 'r.closed_at DESC, r.id DESC', 10),
  });
  await ctx.page(view, 'Player requests', 'requests');
}

/**
 * A request in this campaign. One that isn't was either withdrawn by its player while the page was open, or belongs to
 * another of the DM's campaigns, picked in another tab since this page loaded.
 */
async function dmRequest(ctx: Ctx, requestId: number): Promise<RequestRow> {
  const request = await requestDetail(ctx, requestId);
  if (request) {
    return request;
  }
  const elsewhere = await ctx.db.val<string>(
    `SELECT cp.name FROM requests r JOIN characters ch ON ch.id = r.character_id JOIN campaigns cp ON cp.id = ch.campaign_id
      WHERE r.id = ? AND cp.owner_user_id = ?`,
    [requestId, (await currentUser(ctx))!.id],
  );
  ctx.htmxFail(
    elsewhere != null
      ? `That request is in ${elsewhere}, but you’ve since switched to ${(await currentCampaign(ctx))?.name ?? ''}. Switch back to answer it.`
      : 'That request has already been closed or withdrawn. Reload the page to see it.',
  );
}

/** Close an open request, with the DM's reply or none, and answer with its card and the sidebar badge. */
async function closeRequest(ctx: Ctx, request: RequestRow, reply: string, message: string): Promise<never> {
  const { changes } = await ctx.db.run("UPDATE requests SET status = 'closed', dm_reply = ?, closed_at = ? WHERE id = ? AND status = 'open'", [
    reply,
    now(),
    request.id,
  ]);
  if (!changes) {
    ctx.htmxFail('That request has already been closed or withdrawn. Reload the page to see it.');
  }
  // The character can leave the party (taking their requests) between the update and this read.
  const closed = (await requestDetail(ctx, Number(request.id))) ?? ctx.htmxFail(`${request.character_name} has left the party, and their request with them.`);
  ctx.toast(message);
  ctx.fragment(html`${requestCard(ctx, closed)}
${badge({ id: 'request-badge', count: await openRequestCount(ctx), label: 'requests waiting' })}`);
}

/** Answer the request; the player sees the reply on their Requests page. */
export async function dmRequestReply(ctx: Ctx, requestId: number): Promise<void> {
  await requireDm(ctx);
  const request = await dmRequest(ctx, requestId);
  const reply = ctx.postText('dm_reply', MAX_REQUEST_REPLY_CHARS);
  if (reply === '') {
    ctx.htmxFail('Write a reply first, or use Close without reply.');
  }
  await closeRequest(ctx, request, reply, `Replied to ${request.character_name}.`);
}

/** Close the request with no reply, when it's been dealt with at the table. */
export async function dmRequestClose(ctx: Ctx, requestId: number): Promise<void> {
  await requireDm(ctx);
  const request = await dmRequest(ctx, requestId);
  await closeRequest(ctx, request, '', `Closed ${request.character_name}’s request.`);
}

/** The player's requests to the DM, and the box to write a new one. Seeing a reply clears the Requests badge. */
export async function playerRequests(ctx: Ctx): Promise<void> {
  const char = await requirePlayer(ctx);
  // Unseen replies come first, so the page always shows them however many requests there are, then those still open.
  const requests = await requestList(
    ctx,
    'r.character_id = ?',
    [char.id],
    `CASE WHEN r.status = 'closed' AND r.dm_reply <> '' AND r.reply_seen_at IS NULL THEN 0 WHEN r.status = 'open' THEN 1 ELSE 2 END,
     COALESCE(r.closed_at, r.created_at) DESC, r.id DESC`,
    REQUESTS_SHOWN,
  );
  // Only the replies on the page count as seen; any beyond it keep the badge until a later visit shows them.
  const shown = requests.filter((r) => r.status === 'closed' && r.dm_reply !== '' && r.reply_seen_at === null).map((r) => Number(r.id));
  if (shown.length) {
    await ctx.db.run(`UPDATE requests SET reply_seen_at = ? WHERE character_id = ? AND id IN (${shown.map(() => '?').join(',')})`, [
      now(),
      char.id,
      ...shown,
    ]);
  }
  const draft = ctx.takeOldInput().body;
  const view = playerRequestsView(ctx, {
    char,
    requests,
    openCount: await openRequestCountOf(ctx, Number(char.id)),
    draft: typeof draft === 'string' ? draft : '',
  });
  await ctx.page(view, 'Requests', 'requests');
}

/** Send the DM a request or comment. */
export async function playerRequestCreate(ctx: Ctx): Promise<void> {
  const char = await requirePlayer(ctx);
  const body = ctx.postText('body', MAX_REQUEST_CHARS);
  if (body === '') {
    ctx.backWithError('/requests', 'Write your request first.', []);
  }
  const full = await ctx.db.transaction(async () => {
    // Lock the character first, so two sends at once can't both count the same free slot.
    await ctx.db.val('SELECT id FROM characters WHERE id = ?' + ctx.db.forUpdate, [char.id]);
    const open = await openRequestCountOf(ctx, Number(char.id));
    if (open >= MAX_OPEN_REQUESTS) {
      return open;
    }
    await ctx.db.run("INSERT INTO requests (character_id, body, status, created_at) VALUES (?, ?, 'open', ?)", [char.id, body, now()]);
    return 0;
  });
  if (full) {
    ctx.backWithError(
      '/requests',
      `You have ${full} requests waiting on your DM. Withdraw one, or wait for an answer, before sending more.`,
      ['body'],
      MAX_REQUEST_CHARS,
    );
  }
  ctx.flash('Sent to your DM.');
  ctx.redirect('/requests');
}

/** Take back a request the DM hasn't answered yet. */
export async function playerRequestWithdraw(ctx: Ctx, requestId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const { changes } = await ctx.db.run("DELETE FROM requests WHERE id = ? AND character_id = ? AND status = 'open'", [requestId, char.id]);
  ctx.flash(changes ? 'Request withdrawn.' : 'Your DM has already answered that request.', changes ? 'ok' : 'error');
  ctx.redirect('/requests');
}
