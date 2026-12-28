// Players asking to join a campaign. A DM gives a new player a login with a character in one campaign; a player who has a
// login already asks to join another campaign with its join code, naming the character they'll play, and that
// campaign's DM accepts (making the character) or declines. A login plays one character in each campaign.

import { randomInt } from 'node:crypto';
import type { Ctx, TxCtx } from '../http/context.js';
import { DbError } from '../db/index.js';
import { UserError } from '../lib/errors.js';
import { now } from '../lib/text.js';
import { campaignId } from './campaigns.js';
import { addCharacter } from './characters.js';
import type { Campaign } from './types.js';

/** No 0/O or 1/I, so a code read aloud or copied by hand comes out right. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const JOIN_CODE_LENGTH = 8;

/** How many campaigns a player can be waiting to hear from at once. */
export const MAX_PENDING_JOINS = 10;

export function makeJoinCode(): string {
  let code = '';
  for (let i = 0; i < JOIN_CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

/** A code as typed, as it's stored: uppercase, without the dash or spaces. */
export function normalizeJoinCode(typed: string): string {
  return typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** A code as shown, in two halves: ABCD-EFGH. */
export function formatJoinCode(code: string): string {
  return code.length === JOIN_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/**
 * Give a campaign a new random join code, or with `onlyIfNone` one only if it has none yet. Returns the code it has
 * afterwards, which with `onlyIfNone` may be one another request just gave it. A code another campaign has already is
 * drawn again.
 */
async function drawJoinCode(ctx: Ctx, id: number, onlyIfNone: boolean): Promise<string> {
  for (let tries = 1; ; tries++) {
    try {
      await ctx.db.run('UPDATE campaigns SET join_code = ? WHERE id = ?' + (onlyIfNone ? ' AND join_code IS NULL' : ''), [makeJoinCode(), id]);
      break;
    } catch (e) {
      if (!(e instanceof DbError) || tries >= 5) throw e;
    }
  }
  ctx.memo.delete('campaign');
  return String(await ctx.db.val('SELECT join_code FROM campaigns WHERE id = ?', [id]));
}

/** The campaign's join code, making one the first time it's asked for. */
export async function joinCode(ctx: Ctx, campaign: Campaign): Promise<string> {
  return campaign.join_code ?? drawJoinCode(ctx, Number(campaign.id), true);
}

/** Replace the campaign's join code, so the old one stops working. Requests already sent stay. */
export function newJoinCode(ctx: Ctx, id: number): Promise<string> {
  return drawJoinCode(ctx, id, false);
}

export interface JoinableCampaign {
  id: number;
  name: string;
  dm_name: string | null;
}

/** The campaign with this join code (as typed), with its DM, or null. */
export async function campaignByJoinCode(ctx: Ctx, typed: string): Promise<JoinableCampaign | null> {
  const code = normalizeJoinCode(typed);
  if (code.length !== JOIN_CODE_LENGTH) return null;
  return ctx.db.one<JoinableCampaign>(
    'SELECT cp.id, cp.name, u.username AS dm_name FROM campaigns cp LEFT JOIN users u ON u.id = cp.owner_user_id WHERE cp.join_code = ?',
    [code],
  );
}

export interface JoinRequest {
  id: number;
  campaign_id: number;
  user_id: number;
  username: string;
  character_name: string;
  note: string;
  status: 'pending' | 'declined';
  created_at: string;
}

/** The requests to join the current campaign waiting on its DM, oldest first, each with the login asking. */
export async function pendingJoinRequests(ctx: Ctx): Promise<JoinRequest[]> {
  return ctx.db.all<JoinRequest>(
    `SELECT jr.*, u.username FROM join_requests jr JOIN users u ON u.id = jr.user_id
      WHERE jr.campaign_id = ? AND jr.status = 'pending' ORDER BY jr.id`,
    [await campaignId(ctx)],
  );
}

/** How many requests to join the current campaign wait on its DM, for the sidebar badge. */
export async function pendingJoinCount(ctx: Ctx): Promise<number> {
  return Number(await ctx.db.val("SELECT COUNT(*) FROM join_requests WHERE campaign_id = ? AND status = 'pending'", [await campaignId(ctx)]));
}

export interface OwnJoinRequest {
  id: number;
  campaign_name: string;
  dm_name: string | null;
  character_name: string;
  note: string;
  status: 'pending' | 'declined';
  created_at: string;
}

/** A login's requests to join campaigns, waiting or declined, newest first. */
export function joinRequestsOfLogin(ctx: Ctx, userId: number): Promise<OwnJoinRequest[]> {
  return ctx.db.all<OwnJoinRequest>(
    `SELECT jr.id, cp.name AS campaign_name, u.username AS dm_name, jr.character_name, jr.note, jr.status, jr.created_at
       FROM join_requests jr
       JOIN campaigns cp ON cp.id = jr.campaign_id
       LEFT JOIN users u ON u.id = cp.owner_user_id
      WHERE jr.user_id = ?
      ORDER BY jr.id DESC`,
    [userId],
  );
}

/**
 * Ask, as the login `userId`, to join `campaign` playing `characterName`. Refuses (UserError) a campaign they already
 * play in or already asked to join, and a player waiting on too many already. Asking again after being declined
 * replaces the declined request. Call inside a transaction.
 */
export async function askToJoin(ctx: TxCtx, userId: number, campaign: JoinableCampaign, characterName: string, note: string): Promise<void> {
  // One request at a time per login, so two at once can't both slip under the limit.
  await ctx.db.val('SELECT id FROM users WHERE id = ?' + ctx.db.forUpdate, [userId]);
  const playing = await ctx.db.val<string>('SELECT name FROM characters WHERE user_id = ? AND campaign_id = ?', [userId, campaign.id]);
  if (playing !== null) {
    throw new UserError(`You already play ${playing} in ${campaign.name}.`);
  }
  const earlier = await ctx.db.one<{ id: number; status: string }>('SELECT id, status FROM join_requests WHERE user_id = ? AND campaign_id = ?', [
    userId,
    campaign.id,
  ]);
  if (earlier?.status === 'pending') {
    throw new UserError(`You’ve already asked to join ${campaign.name}. Withdraw that request to ask again.`);
  }
  if (earlier) {
    await ctx.db.run('DELETE FROM join_requests WHERE id = ?', [earlier.id]);
  }
  const waiting = Number(await ctx.db.val("SELECT COUNT(*) FROM join_requests WHERE user_id = ? AND status = 'pending'", [userId]));
  if (waiting >= MAX_PENDING_JOINS) {
    throw new UserError(`You’re already waiting to hear from ${MAX_PENDING_JOINS} campaigns. Withdraw one to ask another.`);
  }
  await ctx.db.run(
    "INSERT INTO join_requests (campaign_id, user_id, character_name, note, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
    [campaign.id, userId, characterName, note, now()],
  );
}

/** Withdraw one of the login's requests, or dismiss a declined one. False when it's gone already (or not theirs). */
export async function withdrawJoinRequest(ctx: Ctx, userId: number, id: number): Promise<boolean> {
  const { changes } = await ctx.db.run('DELETE FROM join_requests WHERE id = ? AND user_id = ?', [id, userId]);
  return changes > 0;
}

/**
 * Accept a request to join the current campaign: the player joins the party as `sheet.name` (what they asked to be
 * called, unless the DM changed it), and the request goes. Refuses (UserError) a request withdrawn or answered already.
 * Returns the character's name and the player's username, with `joined` false when they were in the party already (the
 * DM added them by hand meanwhile), and the request just goes. Call inside a transaction.
 */
export async function acceptJoinRequest(
  ctx: TxCtx,
  id: number,
  sheet: { name: string; classLabel: string; carryCapacity: number },
): Promise<{ name: string; username: string; joined: boolean }> {
  const request = await ctx.db.one<JoinRequest>(
    `SELECT jr.*, u.username FROM join_requests jr JOIN users u ON u.id = jr.user_id
      WHERE jr.id = ? AND jr.campaign_id = ? AND jr.status = 'pending'` + ctx.db.forUpdate,
    [id, await campaignId(ctx)],
  );
  if (!request) {
    throw new UserError('That request was withdrawn or already answered.');
  }
  await ctx.db.run('DELETE FROM join_requests WHERE id = ?', [id]);
  const playing = await ctx.db.val<string>('SELECT name FROM characters WHERE user_id = ? AND campaign_id = ?', [request.user_id, request.campaign_id]);
  if (playing !== null) {
    return { name: playing, username: request.username, joined: false };
  }
  await addCharacter(ctx, {
    campaignId: Number(request.campaign_id),
    userId: Number(request.user_id),
    name: sheet.name,
    classLabel: sheet.classLabel,
    carryCapacity: sheet.carryCapacity,
  });
  return { name: sheet.name, username: request.username, joined: true };
}

/**
 * The name of the DM's other campaign a pending request to join is in, or null: one the DM answers from a page they opened
 * before switching campaigns in another tab.
 */
export async function joinRequestElsewhere(ctx: Ctx, id: number, ownerId: number): Promise<string | null> {
  return ctx.db.val<string>(
    `SELECT cp.name FROM join_requests jr JOIN campaigns cp ON cp.id = jr.campaign_id
      WHERE jr.id = ? AND jr.status = 'pending' AND cp.owner_user_id = ? AND cp.id <> ?`,
    [id, ownerId, await campaignId(ctx)],
  );
}

/** Decline a request to join the current campaign. False when it was withdrawn or answered already. */
export async function declineJoinRequest(ctx: Ctx, id: number): Promise<boolean> {
  const { changes } = await ctx.db.run(
    "UPDATE join_requests SET status = 'declined', decided_at = ? WHERE id = ? AND campaign_id = ? AND status = 'pending'",
    [now(), id, await campaignId(ctx)],
  );
  return changes > 0;
}
