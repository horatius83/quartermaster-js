import type { Router } from 'express';
import { playerOnly } from '../auth/guards.js';
import * as shop from '../handlers/shop.js';
import { featureRouter } from '../http/router.js';

/** Player: the shops and their cart. */
export function shopRouter(): Router {
  return featureRouter((r) => {
    r.get('/shop', playerOnly, shop.shopIndex);
    r.get('/shop/:id', playerOnly, shop.shop);
    r.post('/shop/:id/add', playerOnly, shop.shopAdd);
    r.post('/shop/:id/submit', playerOnly, shop.shopSubmit);
    r.post('/shop/:id/withdraw', playerOnly, shop.shopWithdraw);
    r.post('/shop/:id/pool', playerOnly, shop.shopPool);
    r.post('/shop/line/:id', playerOnly, shop.shopLineQty);
  });
}
