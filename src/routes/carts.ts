import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as carts from '../handlers/carts.js';
import { featureRouter } from '../http/router.js';

/** DM: players' carts. */
export function cartsRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/carts', dmOnly, carts.dmCarts);
    r.post('/dm/carts/:id/approve', dmOnly, carts.dmCartApprove);
    r.post('/dm/carts/:id/decline', dmOnly, carts.dmCartDecline);
    r.post('/dm/cart-items/:id', dmOnly, carts.dmCartItemQty);
    r.post('/dm/cart-items/:id/price', dmOnly, carts.dmCartItemPrice);
  });
}
