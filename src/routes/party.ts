import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as party from '../handlers/party.js';
import { featureRouter } from '../http/router.js';

/** DM: the party's players, and players asking to join. */
export function partyRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/party', dmOnly, party.dmParty);
    r.post('/dm/party', dmOnly, party.dmPartyCreate);
    r.post('/dm/party/:id/password', dmOnly, party.dmPartyPassword);
    r.post('/dm/party/:id/delete', dmOnly, party.dmPartyDelete);
    r.post('/dm/party/join-code', dmOnly, party.dmPartyJoinCode);
    r.post('/dm/party/joins/:id/accept', dmOnly, party.dmJoinAccept);
    r.post('/dm/party/joins/:id/decline', dmOnly, party.dmJoinDecline);
  });
}
