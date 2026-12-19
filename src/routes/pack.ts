import type { Router } from 'express';
import { playerOnly } from '../auth/guards.js';
import * as pack from '../handlers/pack.js';
import { featureRouter } from '../http/router.js';

/** Player: the pack, what's in the party stash, and the other players' packs while the DM shows them. */
export function packRouter(): Router {
  return featureRouter((r) => {
    r.get('/pack', playerOnly, pack.playerPack);
    r.get('/pack/csv', playerOnly, pack.playerPackCsv);
    r.get('/party', playerOnly, pack.playerParty);
    r.post('/pack/put-back', playerOnly, pack.packPutBack);
    r.post('/pack/:id/qty', playerOnly, pack.packQty);
    r.post('/pack/:id/pin', playerOnly, pack.packPin);
    r.post('/pack/:id/unpack', playerOnly, pack.packUnpack);
    r.post('/pack/:id/sell', playerOnly, pack.packSell);
    r.post('/pack/:id/stash', playerOnly, pack.packToParty);
    r.post('/pack/:id/give', playerOnly, pack.packGive);
    r.post('/pack/stash/:id/take', playerOnly, pack.packTakeFromParty);
    r.post('/pack/sales/:id/withdraw', playerOnly, pack.packSaleWithdraw);
    r.post('/pack/sales/:id/accept', playerOnly, pack.packSaleAccept);
    r.post('/pack/sales/:id/decline', playerOnly, pack.packSaleDecline);
  });
}
