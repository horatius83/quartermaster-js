import type { Router } from 'express';
import { dmOnly, dmWithoutCampaign, playerLogin } from '../auth/guards.js';
import * as campaigns from '../handlers/campaigns.js';
import * as joining from '../handlers/joining.js';
import { featureRouter } from '../http/router.js';

/** DM: campaigns. Player: the campaigns they play in, and asking to join another. */
export function campaignsRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/campaigns', dmWithoutCampaign, campaigns.dmCampaigns);
    r.post('/dm/campaigns', dmWithoutCampaign, campaigns.dmCampaignCreate);
    r.post('/dm/campaigns/:id/ruleset', dmOnly, campaigns.dmCampaignSetRuleset);
    r.post('/dm/campaigns/:id/purse', dmOnly, campaigns.dmCampaignPurse);
    r.post('/dm/campaigns/:id/packs', dmOnly, campaigns.dmCampaignPacks);
    r.post('/dm/campaigns/switch', dmOnly, campaigns.dmCampaignSwitch);
    r.post('/dm/campaigns/:id', dmOnly, campaigns.dmCampaignUpdate);
    r.post('/dm/campaigns/:id/delete', dmOnly, campaigns.dmCampaignDelete);
    r.get('/campaigns', playerLogin, joining.playerCampaigns);
    r.post('/campaigns/switch', playerLogin, joining.playerCampaignSwitch);
    r.post('/campaigns/join', playerLogin, joining.playerJoinRequest);
    r.post('/campaigns/join/:id/withdraw', playerLogin, joining.playerJoinWithdraw);
  });
}
