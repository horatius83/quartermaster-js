import type { Router } from 'express';
import * as sales from '../handlers/sales.js';
import { featureRouter } from './run.js';

/** DM: offers to sell from a pack. */
export function salesRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/sales', sales.dmSales);
    r.post('/dm/sales/:id/accept', sales.dmSaleAccept);
    r.post('/dm/sales/:id/counter', sales.dmSaleCounter);
    r.post('/dm/sales/:id/reject', sales.dmSaleReject);
  });
}
