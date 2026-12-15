// A player's campaigns: switching which character they play, and asking to join another campaign with its join code.
// The DM's side (the code, accepting and declining) is on Party & logins, in handlers/party.ts.

import type { Ctx } from '../http/context.js';
import { campaignId, switchCampaign } from '../repo/campaigns.js';
import { loginCharacters } from '../repo/characters.js';
import { waitingByCharacter } from '../repo/layout.js';
import { askToJoin, campaignByJoinCode, joinRequestsOfLogin, withdrawJoinRequest } from '../repo/joins.js';
import { playerCampaignsView } from '../views/player/campaigns.js';

export async function playerCampaigns(ctx: Ctx): Promise<void> {
  const characters = await loginCharacters(ctx, ctx.user.id);
  const view = playerCampaignsView(ctx, {
    characters,
    waiting: await waitingByCharacter(ctx, characters.map((c) => Number(c.id))),
    playing: (await campaignId(ctx)) || null,
    requests: await joinRequestsOfLogin(ctx, ctx.user.id),
    old: ctx.takeOldInput(),
  });
  await ctx.page(view, 'Your campaigns', 'campaigns');
}

/** Play the character in another of the player's campaigns. */
export async function playerCampaignSwitch(ctx: Ctx): Promise<void> {
  const id = ctx.postInt('campaign_id');
  const character = (await loginCharacters(ctx, ctx.user.id)).find((c) => Number(c.campaign_id) === id);
  if (!character) {
    ctx.flash('You’re not in that campaign (any more).', 'error');
    ctx.redirect('/campaigns');
  }
  switchCampaign(ctx, id);
  ctx.flash(`Now playing ${character.name} in ${character.campaign_name}.`);
  ctx.redirect('/pack');
}

export async function playerJoinRequest(ctx: Ctx): Promise<void> {
  const keep = ['code', 'character_name', 'note'];
  const name = ctx.postStr('character_name', 100);
  const note = ctx.postText('note', 500);
  if (name === '') {
    ctx.backWithError('/campaigns', 'Give the character you’ll play a name.', keep);
  }
  const campaign = await campaignByJoinCode(ctx, ctx.postStr('code', 20));
  if (!campaign) {
    ctx.backWithError('/campaigns', 'No campaign has that join code. Check it with your DM.', keep);
  }
  await ctx.orBack('/campaigns', () => ctx.db.transaction(() => askToJoin(ctx, ctx.user.id, campaign, name, note)), keep);
  ctx.flash(`Asked to join ${campaign.name} as ${name}. ${campaign.dm_name ?? 'Its DM'} will let you know.`);
  ctx.redirect('/campaigns');
}

export async function playerJoinWithdraw(ctx: Ctx, id: number): Promise<void> {
  if (!(await withdrawJoinRequest(ctx, ctx.user.id, id))) {
    ctx.flash('That request was already answered or withdrawn.', 'error');
  }
  ctx.redirect('/campaigns');
}
