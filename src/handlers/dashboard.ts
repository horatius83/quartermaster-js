import type { Ctx } from '../http/context.js';
import { currentCampaign } from '../repo/campaigns.js';
import { charactersWithLoad } from '../repo/characters.js';
import { openRequestCount } from '../repo/counts.js';
import { partyPurse } from '../repo/inventory.js';
import { sharesPurse } from '../repo/purse.js';
import { DASHBOARD_REQUESTS_SHOWN, requestList } from '../repo/requests.js';
import { saleList } from '../repo/sales.js';
import { storesSummary } from '../repo/stores.js';
import { dashboardView } from '../views/dm/dashboard.js';
import { pendingCarts } from '../repo/carts.js';

export async function dmDashboard(ctx: Ctx): Promise<void> {
  const characters = await charactersWithLoad(ctx);
  const pending = await pendingCarts(ctx);
  const stores = await storesSummary(ctx);
  const purse = await partyPurse(ctx);
  const partyCoin = purse.coin_cp + characters.reduce((sum, c) => sum + Number(c.coin_cp), 0);

  const view = dashboardView(ctx, {
    campaign: await currentCampaign(ctx),
    characters,
    pending,
    sales: await saleList(ctx, "sa.status = 'pending'"),
    requests: await requestList(ctx, "r.status = 'open'", [], undefined, DASHBOARD_REQUESTS_SHOWN),
    requestCount: await openRequestCount(ctx),
    stores,
    openStores: stores.filter((s) => Number(s.is_open) === 1).length,
    partyCoin,
    purse,
    shared: await sharesPurse(ctx),
  });
  await ctx.page(view, 'Dashboard', 'dashboard');
}
