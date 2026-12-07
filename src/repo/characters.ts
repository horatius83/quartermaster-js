import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';
import type { Character } from './types.js';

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
