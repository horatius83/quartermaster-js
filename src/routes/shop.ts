import type { Router } from 'express';
import * as shop from '../handlers/shop.js';
import { featureRouter } from './run.js';

/** Player: the shops and their cart. */
export function shopRouter(): Router {
  return featureRouter((r) => {
    r.get('/shop', shop.shopIndex);
    r.get('/shop/:id', shop.shop);
    r.post('/shop/:id/add', shop.shopAdd);
    r.post('/shop/:id/submit', shop.shopSubmit);
    r.post('/shop/:id/withdraw', shop.shopWithdraw);
    r.post('/shop/:id/pool', shop.shopPool);
    r.post('/shop/line/:id', shop.shopLineQty);
  });
}
