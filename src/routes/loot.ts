import type { Router } from 'express';
import { dmOnly, playerOnly } from '../auth/guards.js';
import * as loot from '../handlers/loot.js';
import { featureRouter } from '../http/router.js';

/** Loot: the DM's hauls and the loot box, and a player's claims. */
export function lootRouter(): Router {
  return featureRouter((r) => {
    r.get('/dm/loot', dmOnly, loot.dmLootIndex);
    r.post('/dm/loot', dmOnly, loot.dmLootCreate);
    r.get('/dm/loot/:id', dmOnly, loot.dmLoot);
    r.post('/dm/loot/:id', dmOnly, loot.dmLootUpdate);
    r.post('/dm/loot/:id/add', dmOnly, loot.dmLootAdd);
    r.post('/dm/loot/:id/give-all', dmOnly, loot.dmLootGiveAll);
    r.post('/dm/loot/:id/share', dmOnly, loot.dmLootShare);
    r.post('/dm/loot/:id/settle', dmOnly, loot.dmLootSettle);
    r.post('/dm/loot/:id/delete', dmOnly, loot.dmLootDelete);
    r.post('/dm/loot-items/:id/give', dmOnly, loot.dmLootLineGive);
    r.post('/dm/loot-items/:id/roll', dmOnly, loot.dmLootLineRoll);
    r.post('/dm/loot-items/:id/box', dmOnly, loot.dmLootLineBox);
    r.post('/dm/loot-items/:id/delete', dmOnly, loot.dmLootLineDelete);
    r.post('/dm/loot-box/sell', dmOnly, loot.dmLootBoxSell);
    r.post('/dm/loot-box/:id/give', dmOnly, loot.dmLootBoxGive);
    r.post('/dm/loot-box/:id/delete', dmOnly, loot.dmLootBoxDelete);
    r.get('/loot', playerOnly, loot.playerLoot);
    r.post('/loot/items/:id', playerOnly, loot.playerLootClaim);
  });
}
