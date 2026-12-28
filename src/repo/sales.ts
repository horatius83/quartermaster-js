import type { Param } from '../db/types.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { campaignId } from './campaigns.js';
import { campaignValues, ITEM_PRICE } from './items.js';
import { UserError } from '../lib/errors.js';
import { coins } from '../lib/money.js';
import { now } from '../lib/text.js';
import { offeredQuantities, OPEN_SALE_STATUSES, stackKey, unpinStack } from './inventory.js';
import { logInventory } from './log.js';
import { changePurse, lockPurse, MAX_PURSE_CP, PURSE_SQL } from './purse.js';
import type { LoggedItem } from './types.js';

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
  player_note: string;
  dm_note: string;
  created_at: string;
  countered_at: string | null;
  decided_at: string | null;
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
 * The current campaign's sales matching `where` (SQL on sales sa and characters ch; the only values in it come from
 * this code, the rest go in `params`), each with its item, character, how many of that stack the pack holds now
 * (held), and price_cp from salePrice().
 */
async function saleList(ctx: Ctx, where: string, params: Param[] = [], order = 'sa.created_at', limit = 0): Promise<SaleRow[]> {
  const sales = await ctx.db.all<SaleRow>(
    `SELECT sa.*, ch.name AS character_name, ${PURSE_SQL} AS coin_cp, cp.shared_purse, i.name, ${ITEM_PRICE} AS list_price_cp,
            cat.name AS category, cat.slug AS category_slug,
            (SELECT COALESCE(SUM(inv.quantity), 0) FROM inventory inv
              WHERE inv.character_id = sa.character_id AND inv.item_id = sa.item_id AND inv.notes = sa.notes) AS held
       FROM sales sa
       JOIN characters ch ON ch.id = sa.character_id
       JOIN campaigns cp ON cp.id = ch.campaign_id
       JOIN items i ON i.id = sa.item_id
       ${campaignValues('ch.campaign_id')}
       JOIN categories cat ON cat.id = i.category_id
      WHERE ch.campaign_id = ? AND ${where} ORDER BY ${order}, sa.id${limit ? ' LIMIT ' + Math.trunc(limit) : ''}`,
    [await campaignId(ctx), ...params],
  );
  return sales.map((s) => ({ ...s, price_cp: salePrice(s) }));
}

/** A sale of the current campaign, as saleList() gives it. */
export async function saleDetail(ctx: Ctx, saleId: number): Promise<SaleRow | null> {
  return (await saleList(ctx, 'sa.id = ?', [saleId]))[0] ?? null;
}

/**
 * Close a sale: take its items from the pack, pay its price into the purse (the party's, while the campaign shares
 * one) and log both, in one transaction. The DM (byPlayer false) accepts the asking price, of an offer pending or
 * countered (changing their mind about the counter); the player accepts the DM's counter-offer. With seenPrice, it
 * only sells at that price, so a counter-offer the DM changed meanwhile isn't taken unseen. Throws UserError, with a
 * message to show, when it can't.
 */
export function settleSale(ctx: Ctx, saleId: number, byPlayer: boolean, seenPrice: number | null = null): Promise<void> {
  const db = ctx.db;
  return ctx.transaction(async (ctx) => {
    // Lock the sale, then the purse and the stack, so two clicks can't sell the same items twice.
    const sale = await db.one<SaleRow>('SELECT * FROM sales WHERE id = ?' + ctx.db.forUpdate, [saleId]);
    if (!sale || !(byPlayer ? ['countered'] : ['pending', 'countered']).includes(sale.status)) {
      throw new UserError('That offer has already been settled.');
    }
    const purse = await lockPurse(ctx, Number(sale.character_id));
    const char = purse.char;
    const item = (await db.one<LoggedItem>('SELECT id AS item_id, name FROM items WHERE id = ?', [sale.item_id]))!;
    const rows = await db.all<{ id: number; quantity: number }>(
      'SELECT id, quantity FROM inventory WHERE character_id = ? AND item_id = ? AND notes = ? ORDER BY id' + ctx.db.forUpdate,
      [sale.character_id, sale.item_id, sale.notes],
    );
    const qty = Number(sale.quantity);
    const held = rows.reduce((sum, r) => sum + Number(r.quantity), 0);
    if (held < qty) {
      throw new UserError(held ? `${char.name} has only ${held} × ${item.name} left, not ${qty}.` : `${char.name} no longer has the ${item.name}.`);
    }
    const price = byPlayer ? Number(sale.offer_cp) : Number(sale.asking_cp);
    if (seenPrice !== null && seenPrice !== price) {
      throw new UserError(`Your DM changed their offer to ${coins(price)}. Take another look.`);
    }
    if (purse.coin + price > MAX_PURSE_CP) {
      throw new UserError((purse.shared ? 'The party purse' : `${char.name}’s purse`) + ' can’t hold that much coin.');
    }

    let left = qty;
    for (const r of rows) {
      const take = Math.min(left, Number(r.quantity));
      if (take === Number(r.quantity)) {
        await unpinStack(ctx, Number(r.id));
        await db.run('DELETE FROM inventory WHERE id = ?', [r.id]);
      } else {
        await db.run('UPDATE inventory SET quantity = quantity - ? WHERE id = ?', [take, r.id]);
      }
      left -= take;
      if (left === 0) {
        break;
      }
    }
    await logInventory(ctx, Number(char.id), 'sell', { item, qty: -qty, notes: sale.notes, detail: 'Sold for ' + coins(price) });
    await changePurse(ctx, purse, price, 'sell', `For ${qty} × ${item.name}`, `For ${qty} × ${item.name}, sold by ${char.name}`);
    await db.run("UPDATE sales SET status = 'sold', sold_cp = ?, decided_at = ? WHERE id = ?", [price, now(), saleId]);
  });
}

/** Counter an offer still open, or change a counter-offer the player hasn't answered. False when it's settled already. */
export async function counterSale(ctx: Ctx, saleId: number, offerCp: number, dmNote: string): Promise<boolean> {
  const { changes } = await ctx.db.run(
    `UPDATE sales SET status = 'countered', offer_cp = ?, dm_note = ?, countered_at = ? WHERE id = ? AND status IN ${OPEN_SALE_STATUSES}`,
    [offerCp, dmNote, now(), saleId],
  );
  return changes > 0;
}

/** Turn down an offer still open, or take back a counter-offer. False when it's settled already. */
export async function rejectSale(ctx: Ctx, saleId: number, dmNote: string): Promise<boolean> {
  const { changes } = await ctx.db.run(
    `UPDATE sales SET status = 'rejected', dm_note = ?, decided_at = ? WHERE id = ? AND status IN ${OPEN_SALE_STATUSES}`,
    [dmNote, now(), saleId],
  );
  return changes > 0;
}

/**
 * Offer `quantity` of a character's stack to the DM for `askingCp` the lot, refusing (UserError) more than isn't on offer
 * already. Call inside a transaction.
 */
export async function offerForSale(
  ctx: TxCtx,
  characterId: number,
  row: { id: number; item_id: number; notes: string; name: string },
  quantity: number,
  askingCp: number,
  playerNote: string,
): Promise<void> {
  // Lock the stack first, so two offers sent at once can't both count the same items as free.
  const held = await ctx.db.val('SELECT quantity FROM inventory WHERE id = ?' + ctx.db.forUpdate, [row.id]);
  if (held == null) {
    throw new UserError('That item is no longer in your pack.');
  }
  const free = Number(held) - ((await offeredQuantities(ctx, characterId)).get(stackKey(Number(row.item_id), row.notes)) ?? 0);
  if (free <= 0) {
    throw new UserError(`All your ${row.name} are already on offer.`);
  }
  if (quantity < 1 || quantity > free) {
    throw new UserError(free === 1 ? `You can offer 1 ${row.name}.` : `You can offer 1 to ${free} × ${row.name}.`);
  }
  await ctx.db.run(
    `INSERT INTO sales (character_id, item_id, notes, quantity, asking_cp, status, player_note, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [characterId, row.item_id, row.notes, quantity, askingCp, playerNote, now()],
  );
}

/** Take back an offer the DM hasn't answered. False when they have. */
export async function withdrawSale(ctx: Ctx, saleId: number): Promise<boolean> {
  const { changes } = await ctx.db.run("DELETE FROM sales WHERE id = ? AND status = 'pending'", [saleId]);
  return changes > 0;
}

/** Turn down the DM's counter-offer. False when it's withdrawn or settled already. */
export async function declineCounterOffer(ctx: Ctx, saleId: number): Promise<boolean> {
  const { changes } = await ctx.db.run("UPDATE sales SET status = 'declined', decided_at = ? WHERE id = ? AND status = 'countered'", [now(), saleId]);
  return changes > 0;
}

const SETTLED_SQL = "sa.status IN ('sold','rejected','declined')";

/** Offers waiting on the DM, oldest first. */
export function pendingSales(ctx: Ctx): Promise<SaleRow[]> {
  return saleList(ctx, "sa.status = 'pending'");
}

/** The DM's counter-offers the players haven't answered, oldest first. */
export function counteredSales(ctx: Ctx): Promise<SaleRow[]> {
  return saleList(ctx, "sa.status = 'countered'", [], 'sa.countered_at');
}

/** The last `limit` offers settled (sold, rejected or declined), newest first. */
export function settledSales(ctx: Ctx, limit: number): Promise<SaleRow[]> {
  return saleList(ctx, SETTLED_SQL, [], 'sa.decided_at DESC', limit);
}

/** A character's offers still open: counter-offers to answer first, then those waiting on the DM, oldest first. */
export function openSalesOf(ctx: Ctx, characterId: number): Promise<SaleRow[]> {
  return saleList(ctx, "sa.character_id = ? AND sa.status IN ('countered','pending')", [characterId], "CASE sa.status WHEN 'countered' THEN 0 ELSE 1 END, sa.created_at");
}

/** A character's last `limit` settled offers, newest first. */
export function settledSalesOf(ctx: Ctx, characterId: number, limit: number): Promise<SaleRow[]> {
  return saleList(ctx, 'sa.character_id = ? AND ' + SETTLED_SQL, [characterId], 'sa.decided_at DESC', limit);
}
