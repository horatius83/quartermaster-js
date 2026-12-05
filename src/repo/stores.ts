import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';

export interface StoreSummary {
  id: number;
  campaign_id: number;
  name: string;
  is_open: number;
  stock_count: number;
  [column: string]: unknown;
}

/** The current campaign's stores, A–Z, each with how many lines it stocks. */
export async function storesSummary(ctx: Ctx): Promise<StoreSummary[]> {
  return ctx.db.all<StoreSummary>(
    `SELECT s.*, (SELECT COUNT(*) FROM store_stock st WHERE st.store_id = s.id) AS stock_count
       FROM stores s WHERE s.campaign_id = ? ORDER BY s.name`,
    [await campaignId(ctx)],
  );
}
