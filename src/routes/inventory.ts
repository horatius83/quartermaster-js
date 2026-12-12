import type { Router } from 'express';
import * as inventory from '../handlers/inventory.js';
import { featureRouter } from './run.js';

/** DM: each character's inventory. */
export function inventoryRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/inventory', inventory.dmInventoryIndex);
    r.get('/dm/inventory/:id', inventory.dmInventory);
    r.post('/dm/inventory/:id/give', inventory.dmInventoryGive);
    r.post('/dm/inventory/:id/sheet', inventory.dmInventorySheet);
    r.post('/dm/inv/:id/qty', inventory.dmInvQty);
    r.post('/dm/inv/:id/move', inventory.dmInvMove);
    r.post('/dm/inv/:id/delete', inventory.dmInvDelete);
  });
}
