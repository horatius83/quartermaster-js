import type { Param } from '../db/types.js';
import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';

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
export async function requestList(ctx: Ctx, where: string, params: Param[] = [], order = 'r.created_at, r.id', limit = 0): Promise<RequestRow[]> {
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
