import type { Router } from 'express';
import { dmOnly, dmWithoutCampaign } from '../auth/guards.js';
import * as campaigns from '../handlers/campaigns.js';
import { featureRouter } from '../http/router.js';

/** DM: campaigns. */
export function campaignsRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/campaigns', dmWithoutCampaign, campaigns.dmCampaigns);
    r.post('/dm/campaigns', dmWithoutCampaign, campaigns.dmCampaignCreate);
    r.post('/dm/campaigns/:id/ruleset', dmOnly, campaigns.dmCampaignSetRuleset);
    r.post('/dm/campaigns/:id/purse', dmOnly, campaigns.dmCampaignPurse);
    r.post('/dm/campaigns/switch', dmOnly, campaigns.dmCampaignSwitch);
    r.post('/dm/campaigns/:id', dmOnly, campaigns.dmCampaignUpdate);
    r.post('/dm/campaigns/:id/delete', dmOnly, campaigns.dmCampaignDelete);
  });
}
