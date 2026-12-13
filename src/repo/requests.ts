import type { Param } from '../db/types.js';
import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';
import { now } from '../lib/text.js';

/** Longest request a player can send, and longest reply the DM can write, in characters. */
export const MAX_REQUEST_CHARS = 2000;
export const MAX_REQUEST_REPLY_CHARS = 1000;
/** How many requests a player can have waiting on the DM at once, so a stuck key can't bury the DM's page. */
export const MAX_OPEN_REQUESTS = 20;
/** How many of their requests a player's Requests page lists. */
export const REQUESTS_SHOWN = 30;
/** How many open requests the DM's dashboard lists before "and N more". */
export const DASHBOARD_REQUESTS_SHOWN = 5;

export interface RequestRow {
  id: number;
  character_id: number;
  body: string;
  status: string;
  dm_reply: string;
  created_at: string;
  closed_at: string | null;
  reply_seen_at: string | null;
  character_name: string;
  [column: string]: unknown;
}

/**
 * The current campaign's requests matching `where` (SQL on requests r and characters ch), each with its character's
 * name. `order` is the whole ORDER BY, so it should end with r.id (or r.id DESC) to keep requests sent in the same
 * second in order.
 */
async function requestList(ctx: Ctx, where: string, params: Param[] = [], order = 'r.created_at, r.id', limit = 0): Promise<RequestRow[]> {
  return ctx.db.all<RequestRow>(
    `SELECT r.*, ch.name AS character_name
       FROM requests r
       JOIN characters ch ON ch.id = r.character_id
      WHERE ch.campaign_id = ? AND ${where} ORDER BY ${order}${limit ? ' LIMIT ' + Math.trunc(limit) : ''}`,
    [await campaignId(ctx), ...params],
  );
}

/** A request of the current campaign, with its character's name. */
export async function requestDetail(ctx: Ctx, requestId: number): Promise<RequestRow | null> {
  return (await requestList(ctx, 'r.id = ?', [requestId]))[0] ?? null;
}

/** How many of a character's requests wait on the DM. */
export async function openRequestCountOf(ctx: Ctx, characterId: number): Promise<number> {
  return Number(await ctx.db.val("SELECT COUNT(*) FROM requests WHERE character_id = ? AND status = 'open'", [characterId]));
}

/** The name of another of `ownerId`'s campaigns that a request is in, or null. */
export async function requestCampaignName(ctx: Ctx, requestId: number, ownerId: number): Promise<string | null> {
  return ctx.db.val<string>(
    `SELECT cp.name FROM requests r JOIN characters ch ON ch.id = r.character_id JOIN campaigns cp ON cp.id = ch.campaign_id
      WHERE r.id = ? AND cp.owner_user_id = ?`,
    [requestId, ownerId],
  );
}

/** Close a request still open, with the DM's reply or none. False when it's closed or withdrawn already. */
export async function closeOpenRequest(ctx: Ctx, requestId: number, reply: string): Promise<boolean> {
  const { changes } = await ctx.db.run("UPDATE requests SET status = 'closed', dm_reply = ?, closed_at = ? WHERE id = ? AND status = 'open'", [
    reply,
    now(),
    requestId,
  ]);
  return changes > 0;
}

/** Mark the DM's replies to these of a character's requests as seen. */
export async function markRepliesSeen(ctx: Ctx, characterId: number, requestIds: readonly number[]): Promise<void> {
  if (!requestIds.length) return;
  await ctx.db.run(`UPDATE requests SET reply_seen_at = ? WHERE character_id = ? AND id IN (${requestIds.map(() => '?').join(',')})`, [
    now(),
    characterId,
    ...requestIds,
  ]);
}

export async function addRequest(ctx: Ctx, characterId: number, body: string): Promise<void> {
  await ctx.db.run("INSERT INTO requests (character_id, body, status, created_at) VALUES (?, ?, 'open', ?)", [characterId, body, now()]);
}

/** Withdraw a character's request the DM hasn't answered. False when it's answered (or gone) already. */
export async function withdrawRequest(ctx: Ctx, requestId: number, characterId: number): Promise<boolean> {
  const { changes } = await ctx.db.run("DELETE FROM requests WHERE id = ? AND character_id = ? AND status = 'open'", [requestId, characterId]);
  return changes > 0;
}

/** The current campaign's open requests, oldest first: all of them, or the first `limit`. */
export function openRequests(ctx: Ctx, limit = 0): Promise<RequestRow[]> {
  return requestList(ctx, "r.status = 'open'", [], undefined, limit);
}

/** The current campaign's last `limit` closed requests, newest first. */
export function closedRequests(ctx: Ctx, limit: number): Promise<RequestRow[]> {
  return requestList(ctx, "r.status = 'closed'", [], 'r.closed_at DESC, r.id DESC', limit);
}

/**
 * Up to `limit` of a character's requests: replies they haven't seen first, so the page always shows them however many
 * requests there are, then those still open, then the rest, newest first.
 */
export function requestsOf(ctx: Ctx, characterId: number, limit: number): Promise<RequestRow[]> {
  return requestList(
    ctx,
    'r.character_id = ?',
    [characterId],
    `CASE WHEN r.status = 'closed' AND r.dm_reply <> '' AND r.reply_seen_at IS NULL THEN 0 WHEN r.status = 'open' THEN 1 ELSE 2 END,
     COALESCE(r.closed_at, r.created_at) DESC, r.id DESC`,
    limit,
  );
}
