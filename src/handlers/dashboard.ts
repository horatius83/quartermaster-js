import { requireDm } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import { campaignId, currentCampaign } from '../repo/campaigns.js';
import { charactersWithLoad } from '../repo/characters.js';
import { openRequestCount } from '../repo/counts.js';
import { partyPurse } from '../repo/inventory.js';
import { sharesPurse } from '../repo/purse.js';
import { DASHBOARD_REQUESTS_SHOWN, requestList } from '../repo/requests.js';
import { saleList } from '../repo/sales.js';
import { storesSummary } from '../repo/stores.js';
import { dashboardView, type PendingCart } from '../views/dm/dashboard.js';

export async function dmDashboard(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const characters = await charactersWithLoad(ctx);
  const pending = await ctx.db.all<PendingCart>(
    `SELECT c.id, ch.name AS character_name, s.name AS store_name, c.submitted_at,
            COALESCE(SUM(ci.quantity * ci.unit_price_cp), 0) AS total_cp,
            COALESCE(SUM(ci.quantity), 0) AS unit_count
       FROM carts c
       JOIN characters ch ON ch.id = c.character_id
       JOIN stores s ON s.id = c.store_id
       LEFT JOIN cart_items ci ON ci.cart_id = c.id
      WHERE c.status = 'submitted' AND ch.campaign_id = ?
      GROUP BY c.id, ch.name, s.name, c.submitted_at
      ORDER BY c.submitted_at`,
    [await campaignId(ctx)],
  );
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
