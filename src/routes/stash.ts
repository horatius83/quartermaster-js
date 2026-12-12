import type { Router } from 'express';
import * as stash from '../handlers/stash.js';
import { featureRouter } from './run.js';

/** DM: the party purse and stash, when a campaign shares one. */
export function stashRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/party-stash', stash.dmPartyStash);
    r.post('/dm/party-stash/purse', stash.dmPartyStashPurse);
    r.post('/dm/party-stash/give', stash.dmPartyStashGive);
    r.post('/dm/stash/:id/qty', stash.dmStashQty);
    r.post('/dm/stash/:id/move', stash.dmStashMove);
    r.post('/dm/stash/:id/delete', stash.dmStashDelete);
  });
}
