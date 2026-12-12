import type { Router } from 'express';
import * as stores from '../handlers/stores.js';
import { featureRouter } from './run.js';

/** DM: stores and their stock. */
export function storesRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/stores', stores.dmStoresIndex);
    r.post('/dm/stores', stores.dmStoreCreate);
    r.get('/dm/stores/:id', stores.dmStore);
    r.post('/dm/stores/:id', stores.dmStoreUpdate);
    r.post('/dm/stores/:id/toggle', stores.dmStoreToggle);
    r.post('/dm/stores/:id/delete', stores.dmStoreDelete);
    r.post('/dm/stores/:id/copy', stores.dmStoreCopy);
    r.post('/dm/stores/:id/stock', stores.dmStockAdd);
    r.get('/dm/stock/spells', stores.dmStockSpells);
    r.post('/dm/stock/:id', stores.dmStockUpdate);
    r.post('/dm/stock/:id/viewers', stores.dmStockViewers);
    r.post('/dm/stock/:id/sale', stores.dmStockSale);
    r.post('/dm/stock/:id/delete', stores.dmStockDelete);
  });
}
