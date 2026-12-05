import type { Ctx } from './http/context.js';
import * as admin from './handlers/admin.js';
import * as auth from './handlers/auth.js';
import * as campaigns from './handlers/campaigns.js';
import * as carts from './handlers/carts.js';
import * as catalog from './handlers/catalog.js';
import * as dashboard from './handlers/dashboard.js';
import * as history from './handlers/history.js';
import * as inventory from './handlers/inventory.js';
import * as pack from './handlers/pack.js';
import * as party from './handlers/party.js';
import * as requests from './handlers/requests.js';
import * as sales from './handlers/sales.js';
import * as shop from './handlers/shop.js';
import * as stash from './handlers/stash.js';
import * as stores from './handlers/stores.js';

export type Handler = (ctx: Ctx, ...ids: number[]) => Promise<void>;
export type Route = readonly [method: 'GET' | 'POST', pattern: string, handler: Handler];

/** A page the PHP app has that this port doesn't yet. Says so, rather than "nothing on this shelf". */
const notPorted: Handler = async (ctx) => {
  await ctx.abort(501, 'This page hasn’t been ported to the new app yet.');
};

/** Every route, as in the PHP app's public/index.php. Patterns use {name} for integer ids, passed to the handler in order. */
export const ROUTES: readonly Route[] = [
  // Auth & setup
  ['GET', '/', auth.home],
  ['GET', '/login', auth.loginForm],
  ['POST', '/login', auth.loginSubmit],
  ['POST', '/logout', auth.logoutSubmit],
  ['GET', '/setup', auth.setupForm],
  ['POST', '/setup', auth.setupSubmit],
  ['GET', '/account/password', auth.accountPasswordForm],
  ['POST', '/account/password', auth.accountPasswordSubmit],

  // Admin: the dashboard, logins and the account log
  ['GET', '/admin', admin.adminDashboard],
  ['POST', '/admin/srd', notPorted],
  ['GET', '/admin/users', admin.adminUsers],
  ['POST', '/admin/users', admin.adminUserCreate],
  ['POST', '/admin/users/{id}/delete', admin.adminUserDelete],
  ['POST', '/admin/users/{id}/password', admin.adminUserPassword],
  ['POST', '/admin/campaigns/{id}/owner', admin.adminCampaignOwner],
  ['GET', '/admin/log', admin.adminLog],
  ['GET', '/dm/admin-account', admin.adminAccountForm],
  ['POST', '/dm/admin-account', admin.adminAccountSubmit],

  // DM: campaigns
  ['GET', '/dm/campaigns', campaigns.dmCampaigns],
  ['POST', '/dm/campaigns', campaigns.dmCampaignCreate],
  ['POST', '/dm/campaigns/{id}/ruleset', campaigns.dmCampaignSetRuleset],
  ['POST', '/dm/campaigns/{id}/purse', campaigns.dmCampaignPurse],
  ['POST', '/dm/campaigns/switch', campaigns.dmCampaignSwitch],
  ['POST', '/dm/campaigns/{id}', campaigns.dmCampaignUpdate],
  ['POST', '/dm/campaigns/{id}/delete', campaigns.dmCampaignDelete],

  // DM: dashboard & party
  ['GET', '/dm', dashboard.dmDashboard],
  ['GET', '/dm/party', party.dmParty],
  ['POST', '/dm/party', party.dmPartyCreate],
  ['POST', '/dm/party/{id}/password', party.dmPartyPassword],
  ['POST', '/dm/party/{id}/delete', party.dmPartyDelete],

  // DM: inventories
  ['GET', '/dm/inventory', inventory.dmInventoryIndex],
  ['GET', '/dm/inventory/{id}', inventory.dmInventory],
  ['POST', '/dm/inventory/{id}/give', inventory.dmInventoryGive],
  ['POST', '/dm/inventory/{id}/sheet', inventory.dmInventorySheet],
  ['POST', '/dm/inv/{id}/qty', inventory.dmInvQty],
  ['POST', '/dm/inv/{id}/move', inventory.dmInvMove],
  ['POST', '/dm/inv/{id}/delete', inventory.dmInvDelete],
  ['GET', '/dm/history', history.dmHistory],
  ['GET', '/dm/history/party', history.dmHistoryParty],
  ['GET', '/dm/history/{id}', history.dmHistoryCharacter],

  // DM: the party purse and stash, when a campaign shares one
  ['GET', '/dm/party-stash', stash.dmPartyStash],
  ['POST', '/dm/party-stash/purse', stash.dmPartyStashPurse],
  ['POST', '/dm/party-stash/give', stash.dmPartyStashGive],
  ['POST', '/dm/stash/{id}/qty', stash.dmStashQty],
  ['POST', '/dm/stash/{id}/move', stash.dmStashMove],
  ['POST', '/dm/stash/{id}/delete', stash.dmStashDelete],

  // DM: stores
  ['GET', '/dm/stores', stores.dmStoresIndex],
  ['POST', '/dm/stores', stores.dmStoreCreate],
  ['GET', '/dm/stores/{id}', stores.dmStore],
  ['POST', '/dm/stores/{id}', stores.dmStoreUpdate],
  ['POST', '/dm/stores/{id}/toggle', stores.dmStoreToggle],
  ['POST', '/dm/stores/{id}/delete', stores.dmStoreDelete],
  ['POST', '/dm/stores/{id}/copy', stores.dmStoreCopy],
  ['POST', '/dm/stores/{id}/stock', stores.dmStockAdd],
  ['GET', '/dm/stock/spells', stores.dmStockSpells],
  ['POST', '/dm/stock/{id}', stores.dmStockUpdate],
  ['POST', '/dm/stock/{id}/viewers', stores.dmStockViewers],
  ['POST', '/dm/stock/{id}/delete', stores.dmStockDelete],

  // DM: catalog
  ['GET', '/dm/catalog', catalog.dmCatalog],
  ['POST', '/dm/catalog', catalog.dmCatalogCreate],
  ['GET', '/dm/catalog/suggest', catalog.dmCatalogSuggest],
  ['GET', '/dm/catalog/details', catalog.dmCatalogDetails],
  ['POST', '/dm/catalog/{id}', catalog.dmCatalogUpdate],
  ['POST', '/dm/catalog/{id}/delete', catalog.dmCatalogDelete],

  // DM: carts
  ['GET', '/dm/carts', carts.dmCarts],
  ['POST', '/dm/carts/{id}/approve', carts.dmCartApprove],
  ['POST', '/dm/carts/{id}/decline', carts.dmCartDecline],
  ['POST', '/dm/cart-items/{id}', carts.dmCartItemQty],
  ['POST', '/dm/cart-items/{id}/price', carts.dmCartItemPrice],

  // DM: offers to sell from a pack
  ['GET', '/dm/sales', sales.dmSales],
  ['POST', '/dm/sales/{id}/accept', sales.dmSaleAccept],
  ['POST', '/dm/sales/{id}/counter', sales.dmSaleCounter],
  ['POST', '/dm/sales/{id}/reject', sales.dmSaleReject],

  // DM: players' requests and comments
  ['GET', '/dm/requests', requests.dmRequests],
  ['POST', '/dm/requests/{id}/reply', requests.dmRequestReply],
  ['POST', '/dm/requests/{id}/close', requests.dmRequestClose],

  // Player
  ['GET', '/shop', shop.shopIndex],
  ['GET', '/shop/{id}', shop.shop],
  ['POST', '/shop/{id}/add', shop.shopAdd],
  ['POST', '/shop/{id}/submit', shop.shopSubmit],
  ['POST', '/shop/{id}/withdraw', shop.shopWithdraw],
  ['POST', '/shop/line/{id}', shop.shopLineQty],
  ['GET', '/pack', pack.playerPack],
  ['POST', '/pack/{id}/sell', pack.packSell],
  ['POST', '/pack/{id}/stash', pack.packToParty],
  ['POST', '/pack/stash/{id}/take', pack.packTakeFromParty],
  ['POST', '/pack/sales/{id}/withdraw', pack.packSaleWithdraw],
  ['POST', '/pack/sales/{id}/accept', pack.packSaleAccept],
  ['POST', '/pack/sales/{id}/decline', pack.packSaleDecline],
  ['GET', '/history', history.playerHistory],
  ['GET', '/requests', requests.playerRequests],
  ['POST', '/requests', requests.playerRequestCreate],
  ['POST', '/requests/{id}/withdraw', requests.playerRequestWithdraw],
];

interface CompiledRoute {
  method: string;
  regex: RegExp;
  handler: Handler;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function compileRoutes(routes: readonly Route[]): CompiledRoute[] {
  return routes.map(([method, pattern, handler]) => ({
    method,
    regex: new RegExp('^' + pattern.split(/\{\w+\}/).map(escapeRegex).join('(\\d+)') + '$'),
    handler,
  }));
}

/**
 * Find the route for a request and run it, as the PHP app's tiny router did: the first pattern that matches wins, every
 * POST is CSRF-checked before its handler runs, a path that matches only under another method is a 405, and anything
 * else a 404.
 */
export async function dispatch(ctx: Ctx, routes: CompiledRoute[]): Promise<void> {
  const method = ctx.req.method === 'HEAD' ? 'GET' : ctx.req.method;
  const path = ctx.path;
  let allowed = false;
  for (const route of routes) {
    const m = route.regex.exec(path);
    if (!m) continue;
    if (route.method !== method) {
      allowed = true;
      continue;
    }
    if (method === 'POST') {
      await ctx.verifyCsrf();
    }
    await route.handler(ctx, ...m.slice(1).map((id) => parseInt(id, 10)));
    return;
  }
  if (allowed) {
    await ctx.abort(405, 'That action is not allowed here.');
  }
  await ctx.abort(404, 'There is nothing on this shelf.');
}
