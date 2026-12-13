import type { Router } from 'express';
import { dmOnly, playerOnly } from '../auth/guards.js';
import * as history from '../handlers/history.js';
import { featureRouter } from '../http/router.js';

/** The ledger: the DM's, by character or for the party, and a player's own. */
export function historyRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/history', dmOnly, history.dmHistory);
    r.get('/dm/history/party', dmOnly, history.dmHistoryParty);
    r.get('/dm/history/:id', dmOnly, history.dmHistoryCharacter);
    r.get('/history', playerOnly, history.playerHistory);
  });
}
