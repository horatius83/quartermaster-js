import type { Router } from 'express';
import * as party from '../handlers/party.js';
import { featureRouter } from './run.js';

/** DM: the party's players. */
export function partyRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/party', party.dmParty);
    r.post('/dm/party', party.dmPartyCreate);
    r.post('/dm/party/:id/password', party.dmPartyPassword);
    r.post('/dm/party/:id/delete', party.dmPartyDelete);
  });
}
