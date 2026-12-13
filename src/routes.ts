import express, { type Router } from 'express';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { campaignsRouter } from './routes/campaigns.js';
import { cartsRouter } from './routes/carts.js';
import { catalogRouter } from './routes/catalog.js';
import { chipInRouter } from './routes/chip-in.js';
import { dashboardRouter } from './routes/dashboard.js';
import { historyRouter } from './routes/history.js';
import { inventoryRouter } from './routes/inventory.js';
import { lootRouter } from './routes/loot.js';
import { packRouter } from './routes/pack.js';
import { partyRouter } from './routes/party.js';
import { requestsRouter } from './routes/requests.js';
import { run } from './http/router.js';
import { salesRouter } from './routes/sales.js';
import { shopRouter } from './routes/shop.js';
import { stashRouter } from './routes/stash.js';
import { storesRouter } from './routes/stores.js';

/**
 * Every page and action: one router per feature area (src/routes/), each answering its own paths and 405 for a method
 * it doesn't have there. No two areas share a path, so the order they're mounted in doesn't matter. Anything none of
 * them has is a 404.
 */
export function appRouter(): Router {
  const router = express.Router();

  router.use(
    authRouter(),
    adminRouter(),
    campaignsRouter(),
    dashboardRouter(),
    partyRouter(),
    inventoryRouter(),
    historyRouter(),
    stashRouter(),
    lootRouter(),
    storesRouter(),
    catalogRouter(),
    cartsRouter(),
    salesRouter(),
    requestsRouter(),
    shopRouter(),
    packRouter(),
    chipInRouter(),
  );
  router.use(run(async (ctx) => ctx.abort(404, 'There is nothing on this shelf.'), { csrf: false }));

  return router;
}
