import type { Router } from 'express';
import * as history from '../handlers/history.js';
import { featureRouter } from './run.js';

/** The ledger: the DM's, by character or for the party, and a player's own. */
export function historyRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/history', history.dmHistory);
    r.get('/dm/history/party', history.dmHistoryParty);
    r.get('/dm/history/:id', history.dmHistoryCharacter);
    r.get('/history', history.playerHistory);
  });
}
