import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';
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
}

/** All characters with their carried weight and item counts. */
export async function charactersWithLoad(ctx: Ctx): Promise<CharacterWithLoad[]> {
  return ctx.db.all<CharacterWithLoad>(
    `SELECT c.*, u.username,
            COALESCE(SUM(i.weight * inv.quantity), 0) AS load_weight,
            COALESCE(SUM(inv.quantity), 0) AS item_count
       FROM characters c
       LEFT JOIN users u ON u.id = c.user_id
       LEFT JOIN inventory inv ON inv.character_id = c.id
       LEFT JOIN items i ON i.id = inv.item_id
      WHERE c.campaign_id = ?
      GROUP BY c.id, c.campaign_id, c.user_id, c.name, c.class_label, c.coin_cp, c.carry_capacity, c.created_at, u.username
      ORDER BY c.name`,
    [await campaignId(ctx)],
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
export async function lockCharacter(ctx: Ctx, id: number): Promise<void> {
  await ctx.db.val('SELECT id FROM characters WHERE id = ?' + ctx.db.forUpdate, [id]);
}

/** The character a player login plays, or null. */
export function characterOfLogin(ctx: Ctx, userId: number): Promise<Character | null> {
  return ctx.db.one<Character>('SELECT * FROM characters WHERE user_id = ?', [userId]);
}
