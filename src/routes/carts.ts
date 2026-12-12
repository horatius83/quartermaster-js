import type { Router } from 'express';
import * as carts from '../handlers/carts.js';
import { featureRouter } from './run.js';

/** DM: players' carts. */
export function cartsRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/carts', carts.dmCarts);
    r.post('/dm/carts/:id/approve', carts.dmCartApprove);
    r.post('/dm/carts/:id/decline', carts.dmCartDecline);
    r.post('/dm/cart-items/:id', carts.dmCartItemQty);
    r.post('/dm/cart-items/:id/price', carts.dmCartItemPrice);
  });
}
