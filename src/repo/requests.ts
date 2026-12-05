import type { Param } from '../db/types.js';
import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';

/** How many open requests the DM's dashboard lists before "and N more". */
export const DASHBOARD_REQUESTS_SHOWN = 5;

export interface RequestRow {
  id: number;
  character_id: number;
  body: string;
  status: string;
  dm_reply: string;
  created_at: string;
  character_name: string;
  [column: string]: unknown;
}

/**
 * The current campaign's requests matching $where (SQL on requests r and characters ch), each with its character's
 * name. $order is the whole ORDER BY, so it should end with r.id (or r.id DESC) to keep requests sent in the same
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
