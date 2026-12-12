import type { Router } from 'express';
import * as loot from '../handlers/loot.js';
import { featureRouter } from './run.js';

/** Loot: the DM's hauls and the loot box, and a player's claims. */
export function lootRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/loot', loot.dmLootIndex);
    r.post('/dm/loot', loot.dmLootCreate);
    r.get('/dm/loot/:id', loot.dmLoot);
    r.post('/dm/loot/:id', loot.dmLootUpdate);
    r.post('/dm/loot/:id/add', loot.dmLootAdd);
    r.post('/dm/loot/:id/give-all', loot.dmLootGiveAll);
    r.post('/dm/loot/:id/share', loot.dmLootShare);
    r.post('/dm/loot/:id/settle', loot.dmLootSettle);
    r.post('/dm/loot/:id/delete', loot.dmLootDelete);
    r.post('/dm/loot-items/:id/give', loot.dmLootLineGive);
    r.post('/dm/loot-items/:id/roll', loot.dmLootLineRoll);
    r.post('/dm/loot-items/:id/box', loot.dmLootLineBox);
    r.post('/dm/loot-items/:id/delete', loot.dmLootLineDelete);
    r.post('/dm/loot-box/sell', loot.dmLootBoxSell);
    r.post('/dm/loot-box/:id/give', loot.dmLootBoxGive);
    r.post('/dm/loot-box/:id/delete', loot.dmLootBoxDelete);
    r.get('/loot', loot.playerLoot);
    r.post('/loot/items/:id', loot.playerLootClaim);
  });
}
