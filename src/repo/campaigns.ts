// Characters, stores, carts and history belong to a campaign. The lookups here only see the current one (the DM's chosen
// campaign, or a player's own), so an id from another campaign reads as "not found". Each DM sees only the campaigns
// they own, so another DM's campaign reads as "not found" too.

import { currentUser } from '../auth/session.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { now } from '../lib/text.js';
import { campaignValues, carryItem, deleteOwnItems, ITEM_COLUMNS, itemByName } from './items.js';
import type { Campaign, CampaignSummary, Item } from './types.js';

/** The systems a campaign can play, as stored → shown. A campaign's is chosen when it starts and never changes (but see settleCampaignSystem). */
export const CAMPAIGN_RULESETS: Readonly<Record<string, string>> = {
  '5e': '5e',
  '3.5e': '3.5e',
  pf1e: 'Pathfinder 1e',
  pf2e: 'Pathfinder 2e',
};
export const DEFAULT_RULESET = '5e';

export function isRuleset(value: string): boolean {
  return Object.hasOwn(CAMPAIGN_RULESETS, value);
}

/** A system's name as shown to people. */
export function rulesetLabel(ruleset: string): string {
  return isRuleset(ruleset) ? CAMPAIGN_RULESETS[ruleset]! : ruleset;
}

/** The signed-in user's id, which owns the campaigns a DM sees. */
export async function ownerId(ctx: Ctx): Promise<number> {
  return Number((await currentUser(ctx))?.id ?? 0);
}

export async function campaigns(ctx: Ctx): Promise<CampaignSummary[]> {
  return ctx.db.all<CampaignSummary>(
    `SELECT c.*,
            (SELECT COUNT(*) FROM characters ch WHERE ch.campaign_id = c.id) AS character_count,
            (SELECT COUNT(*) FROM stores s WHERE s.campaign_id = c.id) AS store_count,
            (SELECT COUNT(*) FROM party_items pi WHERE pi.campaign_id = c.id) AS stash_count
       FROM campaigns c WHERE c.owner_user_id = ? ORDER BY c.name, c.id`,
    [await ownerId(ctx)],
  );
}

/** Id and name of every campaign this DM runs, for the sidebar's campaign menu. */
export async function campaignNames(ctx: Ctx): Promise<{ id: number; name: string }[]> {
  return ctx.db.all('SELECT id, name FROM campaigns WHERE owner_user_id = ? ORDER BY name, id', [await ownerId(ctx)]);
}

/** One of this DM's campaigns. */
export async function campaignById(ctx: Ctx, id: number): Promise<Campaign | null> {
  return ctx.db.one<Campaign>('SELECT * FROM campaigns WHERE id = ? AND owner_user_id = ?', [id, await ownerId(ctx)]);
}

export async function createCampaign(ctx: Ctx, name: string, ownerUserId: number, ruleset: string = DEFAULT_RULESET): Promise<number> {
  const { insertId } = await ctx.db.run('INSERT INTO campaigns (owner_user_id, name, ruleset, ruleset_open, created_at) VALUES (?, ?, ?, 0, ?)', [
    ownerUserId,
    name,
    ruleset,
    now(),
  ]);
  return insertId;
}

/** The system picked on a form, if it's one a campaign can play. */
export function postedCampaignRuleset(ctx: Ctx): string {
  const ruleset = ctx.postStr('ruleset', 10);
  return isRuleset(ruleset) ? ruleset : DEFAULT_RULESET;
}

/** The campaign being viewed: the one the DM last picked (or the first), or the player's character's. */
export async function currentCampaign(ctx: Ctx): Promise<Campaign | null> {
  if (ctx.memo.has('campaign')) return ctx.memo.get('campaign') as Campaign | null;
  const user = await currentUser(ctx);
  if (!user) {
    return null; // not cached: login may happen later in this request
  }
  if (user.role === 'player') {
    // A player plays in every campaign they have a character in, and sees the one they last picked (or the first).
    const own = await ctx.db.one<Campaign>(
      `SELECT cp.* FROM campaigns cp JOIN characters ch ON ch.campaign_id = cp.id
        WHERE ch.user_id = ? ORDER BY CASE WHEN cp.id = ? THEN 0 ELSE 1 END, cp.name, cp.id LIMIT 1`,
      [user.id, Number(ctx.session.campaign_id ?? 0)],
    );
    if (own) ctx.session.campaign_id = Number(own.id);
    ctx.memo.set('campaign', own);
    return own;
  }
  if (user.role !== 'dm') {
    ctx.memo.set('campaign', null); // the admin runs no campaigns
    return null;
  }
  const campaign =
    (await campaignById(ctx, Number(ctx.session.campaign_id ?? 0))) ??
    (await ctx.db.one<Campaign>('SELECT * FROM campaigns WHERE owner_user_id = ? ORDER BY id LIMIT 1', [user.id]));
  if (!campaign) {
    // A new DM login, or one whose campaigns the admin handed on, starts one under Campaigns and picks its system there
    // (see dmOnly in auth/guards.ts). Not cached, since that campaign may be created later in this request.
    return null;
  }
  ctx.session.campaign_id = Number(campaign.id);
  ctx.memo.set('campaign', campaign);
  return campaign;
}

export async function campaignId(ctx: Ctx): Promise<number> {
  return Number((await currentCampaign(ctx))?.id ?? 0);
}

/** The system the current campaign plays. */
export async function campaignRuleset(ctx: Ctx): Promise<string> {
  return (await currentCampaign(ctx))?.ruleset ?? DEFAULT_RULESET;
}

/** The DM picks which campaign the other DM screens show, or a player which of their characters they play. */
export function switchCampaign(ctx: Ctx, id: number): void {
  ctx.session.campaign_id = id;
  ctx.memo.delete('campaign');
  ctx.memo.delete('character');
}

/**
 * Say which system a campaign from before systems really plays, which can only happen once. Call inside a transaction.
 * The upgrade labelled everything 5e, so the items this campaign uses (in its packs, its party stash, on its shelves, in
 * its carts, its sales and its history) are copied into the chosen system as the campaign's own, and the campaign moves
 * to the copies; its own items just move. Only those: the template also holds items other campaigns use, which aren't
 * this campaign's to take along, and the originals stay, since other campaigns may really be 5e. A name the chosen
 * system already has means that item. Returns how many items were copied.
 */
export async function settleCampaignSystem(ctx: TxCtx, campaign: Campaign, ruleset: string): Promise<number> {
  const db = ctx.db;
  let copied = 0;
  if (ruleset !== campaign.ruleset) {
    const id = Number(campaign.id);
    const used = await db.all<Item>(
      `SELECT ${ITEM_COLUMNS} FROM items i ${campaignValues('?')} WHERE i.ruleset = ? AND i.id IN (
           SELECT inv.item_id FROM inventory inv JOIN characters ch ON ch.id = inv.character_id WHERE ch.campaign_id = ?
           UNION SELECT pi.item_id FROM party_items pi WHERE pi.campaign_id = ?
           UNION SELECT li.item_id FROM loot_items li JOIN loot l ON l.id = li.loot_id WHERE l.campaign_id = ?
           UNION SELECT lb.item_id FROM loot_box lb WHERE lb.campaign_id = ?
           UNION SELECT st.item_id FROM store_stock st JOIN stores s ON s.id = st.store_id WHERE s.campaign_id = ?
           UNION SELECT ci.item_id FROM cart_items ci JOIN carts c ON c.id = ci.cart_id JOIN stores s ON s.id = c.store_id WHERE s.campaign_id = ?
           UNION SELECT sa.item_id FROM sales sa JOIN characters ch ON ch.id = sa.character_id WHERE ch.campaign_id = ?
           UNION SELECT l.item_id FROM inventory_log l WHERE l.campaign_id = ?)`,
      [id, campaign.ruleset, id, id, id, id, id, id, id, id],
    );
    for (const item of used) {
      // The campaign's own item goes to the chosen system as it is, unless it has its own of that name there already.
      if (Number(item.owner_campaign_id) === id && !(await itemByName(ctx, item.name, ruleset, id))) {
        await db.run('UPDATE items SET ruleset = ? WHERE id = ?', [ruleset, Number(item.id)]);
        continue;
      }
      // Anything else is the chosen system's item of that name, or a copy of this one as the campaign's own.
      const known = await itemByName(ctx, item.name, ruleset, id);
      const copy = known ?? (await carryItem(ctx, item, id, id, ruleset));
      if (!known) copied++;
      const move = [Number(copy.id), Number(item.id), id];
      await db.run('UPDATE inventory SET item_id = ? WHERE item_id = ? AND character_id IN (SELECT id FROM characters WHERE campaign_id = ?)', move);
      await db.run('UPDATE pack_pins SET item_id = ? WHERE item_id = ? AND character_id IN (SELECT id FROM characters WHERE campaign_id = ?)', move);
      await db.run('UPDATE party_items SET item_id = ? WHERE item_id = ? AND campaign_id = ?', move);
      await db.run('UPDATE loot_items SET item_id = ? WHERE item_id = ? AND loot_id IN (SELECT id FROM loot WHERE campaign_id = ?)', move);
      await db.run('UPDATE loot_box SET item_id = ? WHERE item_id = ? AND campaign_id = ?', move);
      await db.run('UPDATE store_stock SET item_id = ? WHERE item_id = ? AND store_id IN (SELECT id FROM stores WHERE campaign_id = ?)', move);
      await db.run(
        'UPDATE cart_items SET item_id = ? WHERE item_id = ? AND cart_id IN (SELECT c.id FROM carts c JOIN stores s ON s.id = c.store_id WHERE s.campaign_id = ?)',
        move,
      );
      await db.run('UPDATE sales SET item_id = ? WHERE item_id = ? AND character_id IN (SELECT id FROM characters WHERE campaign_id = ?)', move);
      await db.run('UPDATE inventory_log SET item_id = ? WHERE item_id = ? AND campaign_id = ?', move);
    }
    // The campaign's own items nothing holds go too, so its catalog keeps them; one whose name it already has an item
    // of there stays behind, as the name means that one now.
    // (Picked first and moved one by one: MySQL won't UPDATE items with a subquery on items.)
    const unused = await db.all<{ id: number }>(
      `SELECT i.id FROM items i WHERE i.owner_campaign_id = ? AND i.ruleset = ?
          AND NOT EXISTS (SELECT 1 FROM items there WHERE there.ruleset = ? AND there.owner_campaign_id = ? AND there.name = i.name)`,
      [id, campaign.ruleset, ruleset, id],
    );
    for (const { id: itemId } of unused) {
      await db.run('UPDATE items SET ruleset = ? WHERE id = ?', [ruleset, Number(itemId)]);
    }
  }
  await db.run('UPDATE campaigns SET ruleset = ?, ruleset_open = 0 WHERE id = ?', [ruleset, campaign.id]);
  return copied;
}

/**
 * At setup on an upgraded database, which has campaigns with no DM: hand them all to the new DM `ownerUserId`, and name
 * the first `name`. Returns that first campaign, or null when there were none. Call inside a transaction.
 */
export async function adoptOwnerlessCampaigns(ctx: TxCtx, ownerUserId: number, name: string): Promise<Campaign | null> {
  const first = Number(await ctx.db.val('SELECT id FROM campaigns WHERE owner_user_id IS NULL ORDER BY id LIMIT 1'));
  if (!first) return null;
  await ctx.db.run('UPDATE campaigns SET owner_user_id = ? WHERE owner_user_id IS NULL', [ownerUserId]);
  await ctx.db.run('UPDATE campaigns SET name = ? WHERE id = ?', [name, first]);
  return ctx.db.one<Campaign>('SELECT * FROM campaigns WHERE id = ?', [first]);
}

export async function renameCampaign(ctx: Ctx, id: number, name: string): Promise<void> {
  await ctx.db.run('UPDATE campaigns SET name = ? WHERE id = ?', [name, id]);
}

/** One of `ownerUserId`'s campaigns, locked inside a transaction, or null. */
export function lockOwnCampaign(ctx: TxCtx, id: number, ownerUserId: number): Promise<Campaign | null> {
  return ctx.db.one<Campaign>('SELECT * FROM campaigns WHERE id = ? AND owner_user_id = ?' + ctx.db.forUpdate, [id, ownerUserId]);
}

/** Whether a campaign still has characters, stores, a party stash, a loot box or a haul not finished. */
export async function campaignInUse(ctx: Ctx, id: number): Promise<boolean> {
  const found = await ctx.db.val(
    `SELECT 1 FROM characters WHERE campaign_id = ? UNION ALL SELECT 1 FROM stores WHERE campaign_id = ?
     UNION ALL SELECT 1 FROM party_items WHERE campaign_id = ?
     UNION ALL SELECT 1 FROM loot_box WHERE campaign_id = ? UNION ALL SELECT 1 FROM loot WHERE campaign_id = ? AND status <> 'done' LIMIT 1`,
    [id, id, id, id, id],
  );
  return Boolean(found);
}

export async function campaignCount(ctx: Ctx, ownerUserId: number): Promise<number> {
  return Number(await ctx.db.val('SELECT COUNT(*) FROM campaigns WHERE owner_user_id = ?', [ownerUserId]));
}

/** Delete an empty campaign (see campaignInUse) and its own items. Call inside a transaction. */
export async function deleteCampaign(ctx: TxCtx, id: number): Promise<void> {
  await ctx.db.run('DELETE FROM campaigns WHERE id = ?', [id]);
  await deleteOwnItems(ctx, id);
}

export interface CampaignOwnerRow {
  id: number;
  name: string;
  owner_user_id: number | null;
  character_count: number;
}


/** Every campaign in the install, with its DM and how many characters it has, for handing campaigns between DMs. */
export function campaignOwners(ctx: Ctx): Promise<CampaignOwnerRow[]> {
  return ctx.db.all<CampaignOwnerRow>(
    `SELECT c.id, c.name, c.owner_user_id,
            (SELECT COUNT(*) FROM characters ch WHERE ch.campaign_id = c.id) AS character_count
       FROM campaigns c ORDER BY c.name, c.id`,
  );
}

/** The DM's other campaigns, for copying a store to. */
export async function otherCampaigns(ctx: Ctx): Promise<{ id: number; name: string; ruleset: string }[]> {
  return ctx.db.all('SELECT id, name, ruleset FROM campaigns WHERE owner_user_id = ? AND id <> ? ORDER BY name, id', [await ownerId(ctx), await campaignId(ctx)]);
}

/** Whether the campaign lets its players see each other's packs. */
export function campaignPacksOpen(campaign: Pick<Campaign, 'packs_open'> | null): boolean {
  return Number(campaign?.packs_open ?? 0) === 1;
}

/** Let one of this DM's campaigns' players see each other's packs, or stop. Returns the campaign, or null if it isn't theirs. */
export async function setPacksOpen(ctx: Ctx, id: number, open: boolean): Promise<Campaign | null> {
  const owner = await ownerId(ctx);
  // Locked, so the admin handing the campaign to another DM can't land between the check and the change.
  const campaign = await ctx.transaction(async (ctx) => {
    const campaign = await lockOwnCampaign(ctx, id, owner);
    if (campaign) await ctx.db.run('UPDATE campaigns SET packs_open = ? WHERE id = ?', [open ? 1 : 0, id]);
    return campaign;
  });
  ctx.memo.delete('campaign');
  return campaign;
}
