// Players send the DM requests and comments from their Requests page. The DM replies, which closes the request and
// shows the reply to the player, or closes it without one.

import type { Ctx } from '../http/context.js';
import { html } from '../lib/html.js';
import { currentCampaign } from '../repo/campaigns.js';
import { openRequestCount } from '../repo/counts.js';
import { addRequest, closeOpenRequest, markRepliesSeen, MAX_OPEN_REQUESTS, MAX_REQUEST_CHARS, MAX_REQUEST_REPLY_CHARS, openRequestCountOf, requestCampaignName, requestDetail, requestList, type RequestRow, REQUESTS_SHOWN, withdrawRequest } from '../repo/requests.js';
import { requestCard, dmRequestsView } from '../views/dm/requests.js';
import { badge } from '../views/partials/common.js';
import { playerRequestsView } from '../views/player/requests.js';
import { lockCharacter } from '../repo/characters.js';

export async function dmRequests(ctx: Ctx): Promise<void> {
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
  const elsewhere = await requestCampaignName(ctx, requestId, ctx.user.id);
  ctx.htmxFail(
    elsewhere != null
      ? `That request is in ${elsewhere}, but you’ve since switched to ${(await currentCampaign(ctx))?.name ?? ''}. Switch back to answer it.`
      : 'That request has already been closed or withdrawn. Reload the page to see it.',
  );
}

/** Close an open request, with the DM's reply or none, and answer with its card and the sidebar badge. */
async function closeRequest(ctx: Ctx, request: RequestRow, reply: string, message: string): Promise<never> {
  if (!(await closeOpenRequest(ctx, Number(request.id), reply))) {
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
  const request = await dmRequest(ctx, requestId);
  const reply = ctx.postText('dm_reply', MAX_REQUEST_REPLY_CHARS);
  if (reply === '') {
    ctx.htmxFail('Write a reply first, or use Close without reply.');
  }
  await closeRequest(ctx, request, reply, `Replied to ${request.character_name}.`);
}

/** Close the request with no reply, when it's been dealt with at the table. */
export async function dmRequestClose(ctx: Ctx, requestId: number): Promise<void> {
  const request = await dmRequest(ctx, requestId);
  await closeRequest(ctx, request, '', `Closed ${request.character_name}’s request.`);
}

/** The player's requests to the DM, and the box to write a new one. Seeing a reply clears the Requests badge. */
export async function playerRequests(ctx: Ctx): Promise<void> {
  const char = ctx.character;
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
  await markRepliesSeen(ctx, Number(char.id), shown);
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
  const char = ctx.character;
  const body = ctx.postText('body', MAX_REQUEST_CHARS);
  if (body === '') {
    ctx.backWithError('/requests', 'Write your request first.', []);
  }
  const full = await ctx.db.transaction(async () => {
    // Lock the character first, so two sends at once can't both count the same free slot.
    await lockCharacter(ctx, Number(char.id));
    const open = await openRequestCountOf(ctx, Number(char.id));
    if (open >= MAX_OPEN_REQUESTS) {
      return open;
    }
    await addRequest(ctx, Number(char.id), body);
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
  const char = ctx.character;
  const withdrawn = await withdrawRequest(ctx, requestId, Number(char.id));
  ctx.flash(withdrawn ? 'Request withdrawn.' : 'Your DM has already answered that request.', withdrawn ? 'ok' : 'error');
  ctx.redirect('/requests');
}
