import type { Param } from '../db/types.js';
import type { Ctx } from '../http/context.js';
import { campaignId } from './campaigns.js';
import { PURSE_SQL } from './purse.js';

/** A sale as saleList() gives it: the row, its character, item and category, and what it's for now. */
export interface SaleRow {
  id: number;
  character_id: number;
  item_id: number;
  notes: string;
  quantity: number;
  asking_cp: number;
  offer_cp: number | null;
  sold_cp: number | null;
  status: string;
  created_at: string;
  character_name: string;
  coin_cp: number;
  shared_purse: number;
  name: string;
  list_price_cp: number;
  category: string;
  category_slug: string;
  /** How many of that stack the pack holds now. */
  held: number;
  /** salePrice(): what it sold for, else what's on the table. */
  price_cp: number;
  [column: string]: unknown;
}

/** What a sale is for: what it sold for, else the DM's counter-offer, else what the player asked. */
export function salePrice(sale: Pick<SaleRow, 'sold_cp' | 'offer_cp' | 'asking_cp'>): number {
  return Number(sale.sold_cp ?? sale.offer_cp ?? sale.asking_cp);
}

/**
 * The current campaign's sales matching $where (SQL on sales sa and characters ch; the only values in it come from
 * this code, the rest go in $params), each with its item, character, how many of that stack the pack holds now
 * (held), and price_cp from salePrice().
 */
export async function saleList(ctx: Ctx, where: string, params: Param[] = [], order = 'sa.created_at', limit = 0): Promise<SaleRow[]> {
  const sales = await ctx.db.all<SaleRow>(
    `SELECT sa.*, ch.name AS character_name, ${PURSE_SQL} AS coin_cp, cp.shared_purse, i.name, i.price_cp AS list_price_cp,
            cat.name AS category, cat.slug AS category_slug,
            (SELECT COALESCE(SUM(inv.quantity), 0) FROM inventory inv
              WHERE inv.character_id = sa.character_id AND inv.item_id = sa.item_id AND inv.notes = sa.notes) AS held
       FROM sales sa
       JOIN characters ch ON ch.id = sa.character_id
       JOIN campaigns cp ON cp.id = ch.campaign_id
       JOIN items i ON i.id = sa.item_id
       JOIN categories cat ON cat.id = i.category_id
      WHERE ch.campaign_id = ? AND ${where} ORDER BY ${order}, sa.id${limit ? ' LIMIT ' + Math.trunc(limit) : ''}`,
    [await campaignId(ctx), ...params],
  );
  return sales.map((s) => ({ ...s, price_cp: salePrice(s) }));
}
