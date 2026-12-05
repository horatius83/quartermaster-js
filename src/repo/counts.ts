// The counts behind the badges beside nav links.

import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';

/** Carts sent to the DM, for the sidebar badge. */
export async function pendingCartCount(ctx: Ctx): Promise<number> {
  return Number(
    await ctx.db.val(
      "SELECT COUNT(*) FROM carts c JOIN characters ch ON ch.id = c.character_id WHERE c.status = 'submitted' AND ch.campaign_id = ?",
      [await campaignId(ctx)],
    ),
  );
}

/** Offers to sell waiting on the DM, for the sidebar badge. */
export async function pendingSaleCount(ctx: Ctx): Promise<number> {
  return Number(
    await ctx.db.val(
      "SELECT COUNT(*) FROM sales sa JOIN characters ch ON ch.id = sa.character_id WHERE sa.status = 'pending' AND ch.campaign_id = ?",
      [await campaignId(ctx)],
    ),
  );
}

/** A character's offers with a counter-offer waiting on them, for the player's badge. */
export async function counteredSaleCount(ctx: Ctx, characterId: number): Promise<number> {
  return Number(await ctx.db.val("SELECT COUNT(*) FROM sales WHERE character_id = ? AND status = 'countered'", [characterId]));
}

/** Requests waiting on the DM, for the sidebar badge. */
export async function openRequestCount(ctx: Ctx): Promise<number> {
  return Number(
    await ctx.db.val(
      "SELECT COUNT(*) FROM requests r JOIN characters ch ON ch.id = r.character_id WHERE r.status = 'open' AND ch.campaign_id = ?",
      [await campaignId(ctx)],
    ),
  );
}

/** A character's requests the DM has replied to that they haven't seen yet, for the player's badge. */
export async function unseenReplyCount(ctx: Ctx, characterId: number): Promise<number> {
  return Number(
    await ctx.db.val(
      "SELECT COUNT(*) FROM requests WHERE character_id = ? AND status = 'closed' AND dm_reply <> '' AND reply_seen_at IS NULL",
      [characterId],
    ),
  );
}
