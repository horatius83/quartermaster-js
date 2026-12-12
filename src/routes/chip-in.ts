import type { Router } from 'express';
import * as chipIn from '../handlers/chip-in.js';
import { featureRouter } from './run.js';

/** Player: other players' carts asking the party to chip in, and promises to them. */
export function chipInRouter(): Router {
  return featureRouter((r) => {
    r.get('/chip-in', chipIn.chipIn);
    r.post('/chip-in/:id', chipIn.chipInPledge);
    r.post('/chip-in/:id/withdraw', chipIn.chipInWithdraw);
  });
}
