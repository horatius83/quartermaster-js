import type { Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { coins } from '../lib/money.js';
import { campaignById, campaignCount, setPacksOpen, campaignId, campaignInUse, campaigns, createCampaign, currentCampaign, deleteCampaign, isRuleset, lockOwnCampaign, ownerId, postedCampaignRuleset, renameCampaign, rulesetLabel, settleCampaignSystem, switchCampaign } from '../repo/campaigns.js';
import { setSharedPurse } from '../repo/purse.js';
import { campaignsView, packsSwitch } from '../views/dm/campaigns.js';

export async function dmCampaigns(ctx: Ctx): Promise<void> {
  const view = campaignsView(ctx, { campaigns: await campaigns(ctx), current: await currentCampaign(ctx) });
  await ctx.page(view, 'Campaigns', 'campaigns');
}

export async function dmCampaignCreate(ctx: Ctx): Promise<void> {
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
  const campaign = (await campaignById(ctx, id)) ?? (await ctx.abort(404, 'No such campaign.'));
  const name = ctx.postStr('name', 100);
  if (name === '') {
    ctx.flash('A campaign needs a name.', 'error');
    ctx.redirect('/dm/campaigns');
  }
  await renameCampaign(ctx, id, name);
  ctx.flash(`Renamed ${campaign.name} to ${name}.`);
  ctx.redirect('/dm/campaigns');
}

/** A campaign from before systems says which one it plays. This works once, and only for those campaigns. */
export async function dmCampaignSetRuleset(ctx: Ctx, id: number): Promise<void> {
  const ruleset = ctx.postStr('ruleset', 10);
  if (!isRuleset(ruleset)) {
    ctx.flash('Pick one of the systems in the list.', 'error');
    ctx.redirect('/dm/campaigns');
  }
  const owner = await ownerId(ctx);
  const [campaign, copied] = await ctx.orBack('/dm/campaigns', () =>
    ctx.transaction(async (ctx) => {
      const campaign = await lockOwnCampaign(ctx, id, owner);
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
  const on = ctx.postStr('shared', 1) === '1';
  const [campaign, moved] = await ctx.orBack('/dm/campaigns', () => setSharedPurse(ctx, id, on));
  ctx.flash(
    on
      ? `${campaign.name}’s party now shares one purse, holding ${coins(moved)}. Players can put items in the party stash from their packs.`
      : `${campaign.name}’s party has purses of their own again: ${coins(moved)} was split between them. Anything left in the party stash waits there for you to hand out.`,
  );
  ctx.redirect('/dm/campaigns');
}

/** Let the players see each other's packs, on their Party page, or keep each pack to its own player again. */
export async function dmCampaignPacks(ctx: Ctx, id: number): Promise<void> {
  const open = ctx.postStr('open', 1) === '1';
  const campaign = (await setPacksOpen(ctx, id, open)) ?? (await ctx.abort(404, 'No such campaign.'));
  const message = open
    ? `${campaign.name}’s players can now see each other’s packs, under Party.`
    : `${campaign.name}’s players now see only their own packs, and any you’ve shown them one by one.`;
  if (ctx.isHtmx) {
    // The switch on the Campaigns page flips in place.
    ctx.toast(message);
    ctx.fragment(packsSwitch(ctx, { ...campaign, packs_open: open ? 1 : 0 }));
  }
  ctx.flash(message);
  ctx.redirect('/dm/campaigns');
}

/** Show another campaign on every DM screen. Goes to the dashboard, since the page you were on belongs to the old one. */
export async function dmCampaignSwitch(ctx: Ctx): Promise<void> {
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
  const owner = await ownerId(ctx);
  const campaign = await ctx.orBack('/dm/campaigns', () =>
    ctx.transaction(async (ctx) => {
      const campaign = await lockOwnCampaign(ctx, id, owner);
      if (!campaign) {
        throw new UserError('That campaign is already gone.');
      }
      if (await campaignInUse(ctx, id)) {
        throw new UserError(`Remove ${campaign.name}’s characters, stores, party stash and loot before deleting it.`);
      }
      if ((await campaignCount(ctx, owner)) === 1) {
        throw new UserError('This is your only campaign, so it stays.');
      }
      await deleteCampaign(ctx, id);
      return campaign;
    }),
  );
  if (id === (await campaignId(ctx))) {
    delete ctx.session.campaign_id;
  }
  ctx.flash(`Deleted ${campaign.name}.`);
  ctx.redirect('/dm/campaigns');
}
