import type { Ctx, TxCtx } from '../http/context.js';
import { campaignId, ownerId } from './campaigns.js';
import { campaignValues, ITEM_WEIGHT } from './items.js';
import type { Character } from './types.js';
import { now } from '../lib/text.js';

/** A character in the current campaign. Another campaign's reads as not found. */
export async function characterById(ctx: Ctx, id: number): Promise<Character | null> {
  return ctx.db.one<Character>('SELECT * FROM characters WHERE id = ? AND campaign_id = ?', [id, await campaignId(ctx)]);
}

export interface CharacterWithLoad extends Character {
  username: string | null;
  load_weight: number;
  item_count: number;
  /** How many other campaigns the character's login plays in. */
  other_campaigns: number;
  /** How many of those another DM runs (or no DM does), which keeps this DM from resetting the login's password. */
  other_dm_campaigns: number;
}

/** All characters with their carried weight and item counts. */
export async function charactersWithLoad(ctx: Ctx): Promise<CharacterWithLoad[]> {
  return ctx.db.all<CharacterWithLoad>(
    `SELECT c.*, u.username,
            COALESCE(SUM(${ITEM_WEIGHT} * inv.quantity), 0) AS load_weight,
            COALESCE(SUM(inv.quantity), 0) AS item_count,
            (SELECT COUNT(*) FROM characters o WHERE o.user_id = c.user_id AND o.id <> c.id) AS other_campaigns,
            (SELECT COUNT(*) FROM characters o JOIN campaigns oc ON oc.id = o.campaign_id
              WHERE o.user_id = c.user_id AND (oc.owner_user_id IS NULL OR oc.owner_user_id <> ?)) AS other_dm_campaigns
       FROM characters c
       LEFT JOIN users u ON u.id = c.user_id
       LEFT JOIN inventory inv ON inv.character_id = c.id
       LEFT JOIN items i ON i.id = inv.item_id
       ${campaignValues('c.campaign_id')}
      WHERE c.campaign_id = ?
      GROUP BY c.id, c.campaign_id, c.user_id, c.name, c.class_label, c.coin_cp, c.carry_capacity, c.created_at, u.username
      ORDER BY c.name`,
    [await ownerId(ctx), await campaignId(ctx)],
  );
}

/** Id and name of everyone in the current campaign's party with a login (players, not the DM's NPCs), for pickers. */
export async function playerNames(ctx: Ctx): Promise<{ id: number; name: string }[]> {
  return ctx.db.all('SELECT id, name FROM characters WHERE campaign_id = ? AND user_id IS NOT NULL ORDER BY name', [await campaignId(ctx)]);
}

/** Id and name of everyone in the current campaign's party, for pickers. */
export async function partyNames(ctx: Ctx): Promise<{ id: number; name: string }[]> {
  return ctx.db.all('SELECT id, name FROM characters WHERE campaign_id = ? ORDER BY name', [await campaignId(ctx)]);
}

/** Save what the DM edits on a character's sheet: their own coin, class and how much they can carry. */
export async function saveCharacterSheet(ctx: Ctx, id: number, sheet: { coinCp: number; classLabel: string; carryCapacity: number }): Promise<void> {
  await ctx.db.run('UPDATE characters SET coin_cp = ?, class_label = ?, carry_capacity = ? WHERE id = ?', [
    sheet.coinCp,
    sheet.classLabel,
    sheet.carryCapacity,
    id,
  ]);
}

/** Add a character to a campaign's party, with a login or (an NPC) none. */
export async function addCharacter(
  ctx: Ctx,
  c: { campaignId: number; userId: number | null; name: string; classLabel: string; carryCapacity: number },
): Promise<void> {
  await ctx.db.run(
    'INSERT INTO characters (campaign_id, user_id, name, class_label, coin_cp, carry_capacity, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
    [c.campaignId, c.userId, c.name, c.classLabel, c.carryCapacity, now()],
  );
}

/** Give a character with no login yet this one. False when they already have one. */
export async function linkLogin(ctx: Ctx, characterId: number, userId: number): Promise<boolean> {
  const { changes } = await ctx.db.run('UPDATE characters SET user_id = ? WHERE id = ? AND user_id IS NULL', [userId, characterId]);
  return changes > 0;
}

export async function deleteCharacter(ctx: Ctx, id: number): Promise<void> {
  await ctx.db.run('DELETE FROM characters WHERE id = ?', [id]);
}

/** Lock a character's row, inside a transaction, so changes that count their things happen one at a time. */
export async function lockCharacter(ctx: TxCtx, id: number): Promise<void> {
  await ctx.db.val('SELECT id FROM characters WHERE id = ?' + ctx.db.forUpdate, [id]);
}

/** The character a player login plays in the current campaign, or null. */
export async function characterOfLogin(ctx: Ctx, userId: number): Promise<Character | null> {
  return ctx.db.one<Character>('SELECT * FROM characters WHERE user_id = ? AND campaign_id = ?', [userId, await campaignId(ctx)]);
}

export interface LoginCharacter {
  id: number;
  name: string;
  class_label: string;
  campaign_id: number;
  campaign_name: string;
  owner_user_id: number | null;
  dm_name: string | null;
}

/** Every character a login plays, one per campaign, with the campaign and its DM, by campaign name. */
export function loginCharacters(ctx: Ctx, userId: number): Promise<LoginCharacter[]> {
  return ctx.db.all<LoginCharacter>(
    `SELECT ch.id, ch.name, ch.class_label, ch.campaign_id, cp.name AS campaign_name, cp.owner_user_id, dm.username AS dm_name
       FROM characters ch
       JOIN campaigns cp ON cp.id = ch.campaign_id
       LEFT JOIN users dm ON dm.id = cp.owner_user_id
      WHERE ch.user_id = ?
      ORDER BY cp.name, cp.id`,
    [userId],
  );
}

/** How many characters a login plays in campaigns other DMs run (or no DM does), which their DM can't vouch for. */
export async function charactersElsewhere(ctx: Ctx, userId: number, dmId: number): Promise<number> {
  return Number(
    await ctx.db.val(
      'SELECT COUNT(*) FROM characters ch JOIN campaigns cp ON cp.id = ch.campaign_id WHERE ch.user_id = ? AND (cp.owner_user_id IS NULL OR cp.owner_user_id <> ?)',
      [userId, dmId],
    ),
  );
}

/** The other players' characters in the current campaign (not NPCs), for a player's Party page. */
export async function otherPlayerCharacters(ctx: Ctx, exceptId: number): Promise<Character[]> {
  return ctx.db.all<Character>('SELECT * FROM characters WHERE campaign_id = ? AND user_id IS NOT NULL AND id <> ? ORDER BY name, id', [
    await campaignId(ctx),
    exceptId,
  ]);
}
