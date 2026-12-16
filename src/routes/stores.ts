import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as stores from '../handlers/stores.js';
import { featureRouter } from '../http/router.js';

/** DM: stores and their stock. */
export function storesRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/stores', dmOnly, stores.dmStoresIndex);
    r.post('/dm/stores', dmOnly, stores.dmStoreCreate);
    r.get('/dm/stores/:id', dmOnly, stores.dmStore);
    r.post('/dm/stores/:id', dmOnly, stores.dmStoreUpdate);
    r.post('/dm/stores/:id/toggle', dmOnly, stores.dmStoreToggle);
    r.post('/dm/stores/:id/delete', dmOnly, stores.dmStoreDelete);
    r.post('/dm/stores/:id/copy', dmOnly, stores.dmStoreCopy);
    r.post('/dm/stores/:id/stock', dmOnly, stores.dmStockAdd);
    r.post('/dm/stores/:id/stock/random', dmOnly, stores.dmStockRandom);
    r.get('/dm/stock/spells', dmOnly, stores.dmStockSpells);
    r.post('/dm/stock/:id', dmOnly, stores.dmStockUpdate);
    r.post('/dm/stock/:id/viewers', dmOnly, stores.dmStockViewers);
    r.post('/dm/stock/:id/sale', dmOnly, stores.dmStockSale);
    r.post('/dm/stock/:id/delete', dmOnly, stores.dmStockDelete);
  });
}
