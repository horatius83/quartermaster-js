import { requireDm } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { coins } from '../lib/money.js';
import {
  campaignById,
  campaignId,
  campaigns,
  createCampaign,
  currentCampaign,
  isRuleset,
  ownerId,
  postedCampaignRuleset,
  rulesetLabel,
  settleCampaignSystem,
  switchCampaign,
} from '../repo/campaigns.js';
import { setSharedPurse } from '../repo/purse.js';
import type { Campaign } from '../repo/types.js';
import { campaignsView } from '../views/dm/campaigns.js';

/** Run `fn`, turning a UserError into an error flash and a trip back to Campaigns. */
async function orBack<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) {
      ctx.flash(e.message, 'error');
      ctx.redirect('/dm/campaigns');
    }
    throw e;
  }
}

export async function dmCampaigns(ctx: Ctx): Promise<void> {
  await requireDm(ctx, false);
  const view = campaignsView(ctx, { campaigns: await campaigns(ctx), current: await currentCampaign(ctx) });
  await ctx.page(view, 'Campaigns', 'campaigns');
}

export async function dmCampaignCreate(ctx: Ctx): Promise<void> {
  await requireDm(ctx, false);
  const name = ctx.postStr('name', 100);
  if (name === '') {
    ctx.flash('Give the campaign a name.', 'error');
    ctx.redirect('/dm/campaigns');
  }
  switchCampaign(ctx, await createCampaign(ctx, name, await ownerId(ctx), postedCampaignRuleset(ctx)));
  ctx.flash(`${name} begins. Add its adventurers to get started.`);
  ctx.redirect('/dm/party');
}

export async function dmCampaignUpdate(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const campaign = (await campaignById(ctx, id)) ?? (await ctx.abort(404, 'No such campaign.'));
  const name = ctx.postStr('name', 100);
  if (name === '') {
    ctx.flash('A campaign needs a name.', 'error');
    ctx.redirect('/dm/campaigns');
  }
  await ctx.db.run('UPDATE campaigns SET name = ? WHERE id = ?', [name, id]);
  ctx.flash(`Renamed ${campaign.name} to ${name}.`);
  ctx.redirect('/dm/campaigns');
}

/** A campaign from before systems says which one it plays. This works once, and only for those campaigns. */
export async function dmCampaignSetRuleset(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const ruleset = ctx.postStr('ruleset', 10);
  if (!isRuleset(ruleset)) {
    ctx.flash('Pick one of the systems in the list.', 'error');
    ctx.redirect('/dm/campaigns');
  }
  const owner = await ownerId(ctx);
  const [campaign, copied] = await orBack(ctx, () =>
    ctx.db.transaction(async () => {
      const campaign = await ctx.db.one<Campaign>('SELECT * FROM campaigns WHERE id = ? AND owner_user_id = ?' + ctx.db.forUpdate, [id, owner]);
      if (!campaign) {
        throw new UserError('No such campaign.');
      }
      if (!Number(campaign.ruleset_open)) {
        throw new UserError(`${campaign.name}’s system is already set, and can’t be changed.`);
      }
      return [campaign, await settleCampaignSystem(ctx, campaign, ruleset)] as const;
    }),
  );
  const label = rulesetLabel(ruleset);
  ctx.flash(
    ruleset === campaign.ruleset
      ? `${campaign.name} plays ${label}, and that’s now fixed.`
      : `${campaign.name} now plays ${label}, and that’s now fixed. Its packs and stores moved to ${label} items, and ${copied} ${copied === 1 ? 'item was' : 'items were'} copied into the ${label} catalog.`,
  );
  ctx.redirect('/dm/campaigns');
}

/** Start sharing a party purse (pooling everyone's coin) or stop (splitting it evenly between them). */
export async function dmCampaignPurse(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const on = ctx.postStr('shared', 1) === '1';
  const [campaign, moved] = await orBack(ctx, () => setSharedPurse(ctx, id, on));
  ctx.flash(
    on
      ? `${campaign.name}’s party now shares one purse, holding ${coins(moved)}. Players can put items in the party stash from their packs.`
      : `${campaign.name}’s party has purses of their own again: ${coins(moved)} was split between them. Anything left in the party stash waits there for you to hand out.`,
  );
  ctx.redirect('/dm/campaigns');
}

/** Show another campaign on every DM screen. Goes to the dashboard, since the page you were on belongs to the old one. */
export async function dmCampaignSwitch(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const campaign = (await campaignById(ctx, ctx.postInt('campaign_id'))) ?? (await ctx.abort(404, 'No such campaign.'));
  switchCampaign(ctx, Number(campaign.id));
  ctx.flash(`Now running ${campaign.name}.`);
  ctx.redirect('/dm');
}

/**
 * Only an empty campaign can go, so a slip can't wipe out a party. Its pack history goes with it (ON DELETE CASCADE).
 * The checks run with the campaign row locked: adding a character or store to it has to wait, so none can sneak in.
 */
export async function dmCampaignDelete(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const owner = await ownerId(ctx);
  const db = ctx.db;
  const campaign = await orBack(ctx, () =>
    db.transaction(async () => {
      const campaign = await db.one<Campaign>('SELECT * FROM campaigns WHERE id = ? AND owner_user_id = ?' + db.forUpdate, [id, owner]);
      if (!campaign) {
        throw new UserError('That campaign is already gone.');
      }
      const inUse = await db.val(
        `SELECT 1 FROM characters WHERE campaign_id = ? UNION ALL SELECT 1 FROM stores WHERE campaign_id = ?
         UNION ALL SELECT 1 FROM party_items WHERE campaign_id = ?
         UNION ALL SELECT 1 FROM loot_box WHERE campaign_id = ? UNION ALL SELECT 1 FROM loot WHERE campaign_id = ? AND status <> 'done' LIMIT 1`,
        [id, id, id, id, id],
      );
      if (inUse) {
        throw new UserError(`Remove ${campaign.name}’s characters, stores, party stash and loot before deleting it.`);
      }
      if (Number(await db.val('SELECT COUNT(*) FROM campaigns WHERE owner_user_id = ?', [owner])) === 1) {
        throw new UserError('This is your only campaign, so it stays.');
      }
      await db.run('DELETE FROM campaigns WHERE id = ?', [id]);
      return campaign;
    }),
  );
  if (id === (await campaignId(ctx))) {
    delete ctx.session.campaign_id;
  }
  ctx.flash(`Deleted ${campaign.name}.`);
  ctx.redirect('/dm/campaigns');
}
