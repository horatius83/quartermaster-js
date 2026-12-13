import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as sales from '../handlers/sales.js';
import { featureRouter } from '../http/router.js';

/** DM: offers to sell from a pack. */
export function salesRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/sales', dmOnly, sales.dmSales);
    r.post('/dm/sales/:id/accept', dmOnly, sales.dmSaleAccept);
    r.post('/dm/sales/:id/counter', dmOnly, sales.dmSaleCounter);
    r.post('/dm/sales/:id/reject', dmOnly, sales.dmSaleReject);
  });
}
