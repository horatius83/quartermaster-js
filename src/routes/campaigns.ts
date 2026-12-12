import type { Router } from 'express';
import * as campaigns from '../handlers/campaigns.js';
import { featureRouter } from './run.js';

/** DM: campaigns. */
export function campaignsRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/campaigns', campaigns.dmCampaigns);
    r.post('/dm/campaigns', campaigns.dmCampaignCreate);
    r.post('/dm/campaigns/:id/ruleset', campaigns.dmCampaignSetRuleset);
    r.post('/dm/campaigns/:id/purse', campaigns.dmCampaignPurse);
    r.post('/dm/campaigns/switch', campaigns.dmCampaignSwitch);
    r.post('/dm/campaigns/:id', campaigns.dmCampaignUpdate);
    r.post('/dm/campaigns/:id/delete', campaigns.dmCampaignDelete);
  });
}
