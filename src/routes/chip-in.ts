import type { Router } from 'express';
import { playerOnly } from '../auth/guards.js';
import * as chipIn from '../handlers/chip-in.js';
import { featureRouter } from '../http/router.js';

/** Player: other players' carts asking the party to chip in, and promises to them. */
export function chipInRouter(): Router {
  return featureRouter((r) => {
    r.get('/chip-in', playerOnly, chipIn.chipIn);
    r.post('/chip-in/:id', playerOnly, chipIn.chipInPledge);
    r.post('/chip-in/:id/withdraw', playerOnly, chipIn.chipInWithdraw);
  });
}
