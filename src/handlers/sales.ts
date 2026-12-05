// Players offer things from their packs for sale. The DM accepts the asking price, makes a counter-offer (which the
// player then accepts or declines, on their pack page), or rejects the offer.

import { requireDm } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { now } from '../lib/text.js';
import { pendingSaleCount } from '../repo/counts.js';
import { OPEN_SALE_STATUSES } from '../repo/inventory.js';
import { MAX_SALE_CP } from '../repo/purse.js';
import { saleDetail, saleList, settleSale, type SaleRow } from '../repo/sales.js';
import { badge } from '../views/partials/common.js';
import { saleCard, salesView } from '../views/dm/sales.js';
import { orFail } from './inventory.js';

export async function dmSales(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const view = salesView(ctx, {
    pending: await saleList(ctx, "sa.status = 'pending'"),
    waiting: await saleList(ctx, "sa.status = 'countered'", [], 'sa.countered_at'),
    recent: await saleList(ctx, "sa.status IN ('sold','rejected','declined')", [], 'sa.decided_at DESC', 6),
  });
  await ctx.page(view, 'Sale offers', 'sales');
}

/** A sale in this campaign, or a 404. */
async function dmSale(ctx: Ctx, saleId: number): Promise<SaleRow> {
  return (await saleDetail(ctx, saleId)) ?? (await ctx.abort(404, 'No such offer.'));
}

/** Answer with the sale's card and the sidebar's count of offers waiting. */
async function saleCardResponse(ctx: Ctx, saleId: number, message: string): Promise<never> {
  ctx.toast(message);
  ctx.fragment(html`${saleCard(ctx, (await saleDetail(ctx, saleId))!)}
${badge({ id: 'sale-badge', count: await pendingSaleCount(ctx) })}`);
}

/** Pay the player's asking price, even after countering it. */
export async function dmSaleAccept(ctx: Ctx, saleId: number): Promise<void> {
  await requireDm(ctx);
  const sale = await dmSale(ctx, saleId);
  await orFail(ctx, () => settleSale(ctx, saleId, false));
  await saleCardResponse(ctx, saleId, `Bought ${Number(sale.quantity)} × ${sale.name} from ${sale.character_name} for ${coins(Number(sale.asking_cp))}.`);
}

/** Offer the player another price for the lot. A counter-offer still waiting on the player can be changed. */
export async function dmSaleCounter(ctx: Ctx, saleId: number): Promise<void> {
  await requireDm(ctx);
  const sale = await dmSale(ctx, saleId);
  const offer = parsePrice(ctx.postStr('offer', 40));
  if (offer === null || offer <= 0 || offer > MAX_SALE_CP) {
    ctx.htmxFail('Name your counter-offer, like “6 gp” or “4 gp 5 sp”.');
  }
  const { changes } = await ctx.db.run(
    `UPDATE sales SET status = 'countered', offer_cp = ?, dm_note = ?, countered_at = ? WHERE id = ? AND status IN ${OPEN_SALE_STATUSES}`,
    [offer, ctx.postStr('dm_note', 500), now(), saleId],
  );
  if (!changes) {
    ctx.htmxFail('That offer has already been settled.');
  }
  await saleCardResponse(ctx, saleId, `Offered ${sale.character_name} ${coins(offer)} for the ${sale.name}.`);
}

/** Turn the offer down, or take back a counter-offer the player hasn't answered. The items stay in the pack. */
export async function dmSaleReject(ctx: Ctx, saleId: number): Promise<void> {
  await requireDm(ctx);
  const sale = await dmSale(ctx, saleId);
  const { changes } = await ctx.db.run(
    `UPDATE sales SET status = 'rejected', dm_note = ?, decided_at = ? WHERE id = ? AND status IN ${OPEN_SALE_STATUSES}`,
    [ctx.postStr('dm_note', 500), now(), saleId],
  );
  if (!changes) {
    ctx.htmxFail('That offer has already been settled.');
  }
  await saleCardResponse(ctx, saleId, `Rejected ${sale.character_name}’s offer for the ${sale.name}.`);
}
