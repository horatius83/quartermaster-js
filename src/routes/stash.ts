import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as stash from '../handlers/stash.js';
import { featureRouter } from '../http/router.js';

/** DM: the party purse and stash, when a campaign shares one. */
export function stashRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/party-stash', dmOnly, stash.dmPartyStash);
    r.post('/dm/party-stash/purse', dmOnly, stash.dmPartyStashPurse);
    r.post('/dm/party-stash/give', dmOnly, stash.dmPartyStashGive);
    r.post('/dm/stash/:id/qty', dmOnly, stash.dmStashQty);
    r.post('/dm/stash/:id/move', dmOnly, stash.dmStashMove);
    r.post('/dm/stash/:id/delete', dmOnly, stash.dmStashDelete);
  });
}
