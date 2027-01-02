import type { Router } from 'express';
import { dmOnly } from '../auth/guards.js';
import * as inventoryImport from '../handlers/inventory-import.js';
import * as inventory from '../handlers/inventory.js';
import { featureRouter } from '../http/router.js';

/** DM: each character's inventory. */
export function inventoryRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/inventory', dmOnly, inventory.dmInventoryIndex);
    r.get('/dm/inventory/:id', dmOnly, inventory.dmInventory);
    r.post('/dm/inventory/:id/give', dmOnly, inventory.dmInventoryGive);
    r.post('/dm/inventory/:id/sheet', dmOnly, inventory.dmInventorySheet);
    r.post('/dm/inventory/:id/viewers', dmOnly, inventory.dmInventoryViewers);
    r.post('/dm/inventory/:id/import', dmOnly, inventoryImport.dmInventoryImport);
    r.post('/dm/inventory/:id/import/confirm', dmOnly, inventoryImport.dmInventoryImportConfirm);
    r.post('/dm/inv/:id/qty', dmOnly, inventory.dmInvQty);
    r.post('/dm/inv/:id/move', dmOnly, inventory.dmInvMove);
    r.post('/dm/inv/:id/delete', dmOnly, inventory.dmInvDelete);
  });
}
