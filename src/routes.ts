import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { Halt, type Ctx } from './http/context.js';
import * as admin from './handlers/admin.js';
import * as auth from './handlers/auth.js';
import * as campaigns from './handlers/campaigns.js';
import * as carts from './handlers/carts.js';
import * as catalog from './handlers/catalog.js';
import * as chipIn from './handlers/chip-in.js';
import * as dashboard from './handlers/dashboard.js';
import * as history from './handlers/history.js';
import * as inventory from './handlers/inventory.js';
import * as loot from './handlers/loot.js';
import * as pack from './handlers/pack.js';
import * as party from './handlers/party.js';
import * as requests from './handlers/requests.js';
import * as sales from './handlers/sales.js';
import * as shop from './handlers/shop.js';
import * as stash from './handlers/stash.js';
import * as stores from './handlers/stores.js';

export type Handler = (ctx: Ctx, ...ids: number[]) => Promise<void>;

/** The request's Ctx, made by app.ts before the router runs. */
export function ctxOf(res: Response): Ctx {
  return res.locals.ctx as Ctx;
}

/**
 * Express middleware that runs `handler` with the request's Ctx and its :id as a number. A POST's CSRF token is
 * checked first. Ctx's redirect(), page(), abort() and the like send the response and throw Halt, which ends the
 * request here; any other error goes on to the app's error handler.
 *
 * The request's database connection is handed back here, when the handler has finished with it, and not when the response
 * ends: a visitor who hangs up ends the response while the handler is still partway through, perhaps in a transaction.
 */
function run(handler: Handler, { csrf = true } = {}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const ctx = ctxOf(res);
    try {
      if (csrf && req.method === 'POST') {
        await ctx.verifyCsrf();
      }
      await handler(ctx, ...Object.values(req.params).map(Number));
    } catch (e) {
      if (!(e instanceof Halt)) next(e);
    } finally {
      ctx.db.release();
    }
  };
}

/** Every page and action. GET routes answer HEAD too, as Express does. */
export function appRouter(): Router {
  const router = express.Router();

  // Ids are whole numbers: /dm/stores/new or /dm/stores/1e3 is no store, so it's left to fall through to a 404.
  router.param('id', (_req, _res, next, value: string) => {
    next(/^\d+$/.test(value) ? undefined : 'route');
  });

  // Auth & setup
  router.get('/', run(auth.home));
  router.get('/login', run(auth.loginForm));
  router.post('/login', run(auth.loginSubmit));
  router.post('/logout', run(auth.logoutSubmit));
  router.get('/setup', run(auth.setupForm));
  router.post('/setup', run(auth.setupSubmit));
  router.get('/account/password', run(auth.accountPasswordForm));
  router.post('/account/password', run(auth.accountPasswordSubmit));

  // Admin: the dashboard and the SRD items, logins and the account log
  router.get('/admin', run(admin.adminDashboard));
  router.post('/admin/srd', run(admin.adminImportSrd));
  router.get('/admin/users', run(admin.adminUsers));
  router.post('/admin/users', run(admin.adminUserCreate));
  router.post('/admin/users/:id/delete', run(admin.adminUserDelete));
  router.post('/admin/users/:id/password', run(admin.adminUserPassword));
  router.post('/admin/campaigns/:id/owner', run(admin.adminCampaignOwner));
  router.get('/admin/log', run(admin.adminLog));
  router.get('/dm/admin-account', run(admin.adminAccountForm));
  router.post('/dm/admin-account', run(admin.adminAccountSubmit));

  // DM: campaigns
  router.get('/dm/campaigns', run(campaigns.dmCampaigns));
  router.post('/dm/campaigns', run(campaigns.dmCampaignCreate));
  router.post('/dm/campaigns/:id/ruleset', run(campaigns.dmCampaignSetRuleset));
  router.post('/dm/campaigns/:id/purse', run(campaigns.dmCampaignPurse));
  router.post('/dm/campaigns/switch', run(campaigns.dmCampaignSwitch));
  router.post('/dm/campaigns/:id', run(campaigns.dmCampaignUpdate));
  router.post('/dm/campaigns/:id/delete', run(campaigns.dmCampaignDelete));

  // DM: dashboard & party
  router.get('/dm', run(dashboard.dmDashboard));
  router.get('/dm/party', run(party.dmParty));
  router.post('/dm/party', run(party.dmPartyCreate));
  router.post('/dm/party/:id/password', run(party.dmPartyPassword));
  router.post('/dm/party/:id/delete', run(party.dmPartyDelete));

  // DM: inventories
  router.get('/dm/inventory', run(inventory.dmInventoryIndex));
  router.get('/dm/inventory/:id', run(inventory.dmInventory));
  router.post('/dm/inventory/:id/give', run(inventory.dmInventoryGive));
  router.post('/dm/inventory/:id/sheet', run(inventory.dmInventorySheet));
  router.post('/dm/inv/:id/qty', run(inventory.dmInvQty));
  router.post('/dm/inv/:id/move', run(inventory.dmInvMove));
  router.post('/dm/inv/:id/delete', run(inventory.dmInvDelete));
  router.get('/dm/history', run(history.dmHistory));
  router.get('/dm/history/party', run(history.dmHistoryParty));
  router.get('/dm/history/:id', run(history.dmHistoryCharacter));

  // DM: the party purse and stash, when a campaign shares one
  router.get('/dm/party-stash', run(stash.dmPartyStash));
  router.post('/dm/party-stash/purse', run(stash.dmPartyStashPurse));
  router.post('/dm/party-stash/give', run(stash.dmPartyStashGive));
  router.post('/dm/stash/:id/qty', run(stash.dmStashQty));
  router.post('/dm/stash/:id/move', run(stash.dmStashMove));
  router.post('/dm/stash/:id/delete', run(stash.dmStashDelete));

  // DM: loot, and the loot box
  router.get('/dm/loot', run(loot.dmLootIndex));
  router.post('/dm/loot', run(loot.dmLootCreate));
  router.get('/dm/loot/:id', run(loot.dmLoot));
  router.post('/dm/loot/:id', run(loot.dmLootUpdate));
  router.post('/dm/loot/:id/add', run(loot.dmLootAdd));
  router.post('/dm/loot/:id/give-all', run(loot.dmLootGiveAll));
  router.post('/dm/loot/:id/share', run(loot.dmLootShare));
  router.post('/dm/loot/:id/settle', run(loot.dmLootSettle));
  router.post('/dm/loot/:id/delete', run(loot.dmLootDelete));
  router.post('/dm/loot-items/:id/give', run(loot.dmLootLineGive));
  router.post('/dm/loot-items/:id/roll', run(loot.dmLootLineRoll));
  router.post('/dm/loot-items/:id/box', run(loot.dmLootLineBox));
  router.post('/dm/loot-items/:id/delete', run(loot.dmLootLineDelete));
  router.post('/dm/loot-box/sell', run(loot.dmLootBoxSell));
  router.post('/dm/loot-box/:id/give', run(loot.dmLootBoxGive));
  router.post('/dm/loot-box/:id/delete', run(loot.dmLootBoxDelete));

  // DM: stores
  router.get('/dm/stores', run(stores.dmStoresIndex));
  router.post('/dm/stores', run(stores.dmStoreCreate));
  router.get('/dm/stores/:id', run(stores.dmStore));
  router.post('/dm/stores/:id', run(stores.dmStoreUpdate));
  router.post('/dm/stores/:id/toggle', run(stores.dmStoreToggle));
  router.post('/dm/stores/:id/delete', run(stores.dmStoreDelete));
  router.post('/dm/stores/:id/copy', run(stores.dmStoreCopy));
  router.post('/dm/stores/:id/stock', run(stores.dmStockAdd));
  router.get('/dm/stock/spells', run(stores.dmStockSpells));
  router.post('/dm/stock/:id', run(stores.dmStockUpdate));
  router.post('/dm/stock/:id/viewers', run(stores.dmStockViewers));
  router.post('/dm/stock/:id/delete', run(stores.dmStockDelete));

  // DM: catalog
  router.get('/dm/catalog', run(catalog.dmCatalog));
  router.post('/dm/catalog', run(catalog.dmCatalogCreate));
  router.get('/dm/catalog/suggest', run(catalog.dmCatalogSuggest));
  router.get('/dm/catalog/details', run(catalog.dmCatalogDetails));
  router.post('/dm/catalog/:id', run(catalog.dmCatalogUpdate));
  router.post('/dm/catalog/:id/delete', run(catalog.dmCatalogDelete));

  // DM: carts
  router.get('/dm/carts', run(carts.dmCarts));
  router.post('/dm/carts/:id/approve', run(carts.dmCartApprove));
  router.post('/dm/carts/:id/decline', run(carts.dmCartDecline));
  router.post('/dm/cart-items/:id', run(carts.dmCartItemQty));
  router.post('/dm/cart-items/:id/price', run(carts.dmCartItemPrice));

  // DM: offers to sell from a pack
  router.get('/dm/sales', run(sales.dmSales));
  router.post('/dm/sales/:id/accept', run(sales.dmSaleAccept));
  router.post('/dm/sales/:id/counter', run(sales.dmSaleCounter));
  router.post('/dm/sales/:id/reject', run(sales.dmSaleReject));

  // DM: players' requests and comments
  router.get('/dm/requests', run(requests.dmRequests));
  router.post('/dm/requests/:id/reply', run(requests.dmRequestReply));
  router.post('/dm/requests/:id/close', run(requests.dmRequestClose));

  // Player
  router.get('/shop', run(shop.shopIndex));
  router.get('/shop/:id', run(shop.shop));
  router.post('/shop/:id/add', run(shop.shopAdd));
  router.post('/shop/:id/submit', run(shop.shopSubmit));
  router.post('/shop/:id/withdraw', run(shop.shopWithdraw));
  router.post('/shop/:id/pool', run(shop.shopPool));
  router.post('/shop/line/:id', run(shop.shopLineQty));
  router.get('/pack', run(pack.playerPack));
  router.post('/pack/:id/sell', run(pack.packSell));
  router.post('/pack/:id/stash', run(pack.packToParty));
  router.post('/pack/:id/give', run(pack.packGive));
  router.post('/pack/stash/:id/take', run(pack.packTakeFromParty));
  router.post('/pack/sales/:id/withdraw', run(pack.packSaleWithdraw));
  router.post('/pack/sales/:id/accept', run(pack.packSaleAccept));
  router.post('/pack/sales/:id/decline', run(pack.packSaleDecline));
  router.get('/chip-in', run(chipIn.chipIn));
  router.post('/chip-in/:id', run(chipIn.chipInPledge));
  router.post('/chip-in/:id/withdraw', run(chipIn.chipInWithdraw));
  router.get('/history', run(history.playerHistory));
  router.get('/loot', run(loot.playerLoot));
  router.post('/loot/items/:id', run(loot.playerLootClaim));
  router.get('/requests', run(requests.playerRequests));
  router.post('/requests', run(requests.playerRequestCreate));
  router.post('/requests/:id/withdraw', run(requests.playerRequestWithdraw));

  // A path above under another method, such as a GET of a form's POST address.
  router.all(
    [
    '/',
    '/login',
    '/logout',
    '/setup',
    '/account/password',
    '/admin',
    '/admin/srd',
    '/admin/users',
    '/admin/users/:id/delete',
    '/admin/users/:id/password',
    '/admin/campaigns/:id/owner',
    '/admin/log',
    '/dm/admin-account',
    '/dm/campaigns',
    '/dm/campaigns/:id/ruleset',
    '/dm/campaigns/:id/purse',
    '/dm/campaigns/switch',
    '/dm/campaigns/:id',
    '/dm/campaigns/:id/delete',
    '/dm',
    '/dm/party',
    '/dm/party/:id/password',
    '/dm/party/:id/delete',
    '/dm/inventory',
    '/dm/inventory/:id',
    '/dm/inventory/:id/give',
    '/dm/inventory/:id/sheet',
    '/dm/inv/:id/qty',
    '/dm/inv/:id/move',
    '/dm/inv/:id/delete',
    '/dm/history',
    '/dm/history/party',
    '/dm/history/:id',
    '/dm/party-stash',
    '/dm/party-stash/purse',
    '/dm/party-stash/give',
    '/dm/stash/:id/qty',
    '/dm/stash/:id/move',
    '/dm/stash/:id/delete',
    '/dm/loot',
    '/dm/loot/:id',
    '/dm/loot/:id/add',
    '/dm/loot/:id/give-all',
    '/dm/loot/:id/share',
    '/dm/loot/:id/settle',
    '/dm/loot/:id/delete',
    '/dm/loot-items/:id/give',
    '/dm/loot-items/:id/roll',
    '/dm/loot-items/:id/box',
    '/dm/loot-items/:id/delete',
    '/dm/loot-box/sell',
    '/dm/loot-box/:id/give',
    '/dm/loot-box/:id/delete',
    '/dm/stores',
    '/dm/stores/:id',
    '/dm/stores/:id/toggle',
    '/dm/stores/:id/delete',
    '/dm/stores/:id/copy',
    '/dm/stores/:id/stock',
    '/dm/stock/spells',
    '/dm/stock/:id',
    '/dm/stock/:id/viewers',
    '/dm/stock/:id/delete',
    '/dm/catalog',
    '/dm/catalog/suggest',
    '/dm/catalog/details',
    '/dm/catalog/:id',
    '/dm/catalog/:id/delete',
    '/dm/carts',
    '/dm/carts/:id/approve',
    '/dm/carts/:id/decline',
    '/dm/cart-items/:id',
    '/dm/cart-items/:id/price',
    '/dm/sales',
    '/dm/sales/:id/accept',
    '/dm/sales/:id/counter',
    '/dm/sales/:id/reject',
    '/dm/requests',
    '/dm/requests/:id/reply',
    '/dm/requests/:id/close',
    '/shop',
    '/shop/:id',
    '/shop/:id/add',
    '/shop/:id/submit',
    '/shop/:id/withdraw',
    '/shop/:id/pool',
    '/shop/line/:id',
    '/pack',
    '/pack/:id/sell',
    '/pack/:id/stash',
    '/pack/:id/give',
    '/pack/stash/:id/take',
    '/pack/sales/:id/withdraw',
    '/pack/sales/:id/accept',
    '/pack/sales/:id/decline',
    '/chip-in',
    '/chip-in/:id',
    '/chip-in/:id/withdraw',
    '/history',
    '/loot',
    '/loot/items/:id',
    '/requests',
    '/requests/:id/withdraw',
    ],
    run(async (ctx) => ctx.abort(405, 'That action is not allowed here.'), { csrf: false }),
  );
  router.use(run(async (ctx) => ctx.abort(404, 'There is nothing on this shelf.'), { csrf: false }));

  return router;
}
