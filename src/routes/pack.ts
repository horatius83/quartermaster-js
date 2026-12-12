import type { Router } from 'express';
import * as pack from '../handlers/pack.js';
import { featureRouter } from './run.js';

/** Player: the pack, and what's in the party stash. */
export function packRouter(): Router {
  return featureRouter((r) => {
    r.get('/pack', pack.playerPack);
    r.post('/pack/put-back', pack.packPutBack);
    r.post('/pack/:id/qty', pack.packQty);
    r.post('/pack/:id/unpack', pack.packUnpack);
    r.post('/pack/:id/sell', pack.packSell);
    r.post('/pack/:id/stash', pack.packToParty);
    r.post('/pack/:id/give', pack.packGive);
    r.post('/pack/stash/:id/take', pack.packTakeFromParty);
    r.post('/pack/sales/:id/withdraw', pack.packSaleWithdraw);
    r.post('/pack/sales/:id/accept', pack.packSaleAccept);
    r.post('/pack/sales/:id/decline', pack.packSaleDecline);
  });
}
