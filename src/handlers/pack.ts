// The player's own pack: using things up, unpacking bundles of ammunition, offering stacks for sale and answering the
// DM's counter-offers, handing things to others in the party, and the party stash.

import { requirePlayer } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { now } from '../lib/text.js';
import { cartDetail, type CartDetail } from '../repo/carts.js';
import { characterById, playerNames } from '../repo/characters.js';
import {
  carriedWeight,
  inventoryRow,
  inventoryRows,
  offeredQuantities,
  packToPack,
  packToStash,
  partyStashRow,
  partyStashRows,
  putBackInPack,
  stackKey,
  stashToPack,
  stepPack,
  unpackBundle,
  type StackRow,
} from '../repo/inventory.js';
import { MAX_SALE_CP, sharesPurse, spendableCp } from '../repo/purse.js';
import { saleDetail, saleList, settleSale, type SaleRow } from '../repo/sales.js';
import type { Character } from '../repo/types.js';
import { carriedTotal } from '../views/partials/pack.js';
import { packRow, packView, type PackStack } from '../views/player/pack.js';

/** Stacks with how many of each aren't on offer to sell. */
async function withSellable(ctx: Ctx, charId: number, rows: StackRow[]): Promise<PackStack[]> {
  const offered = await offeredQuantities(ctx, charId);
  return rows.map((r) => ({ ...r, sellable: Math.max(0, Number(r.quantity) - (offered.get(stackKey(Number(r.item_id), r.notes)) ?? 0)) }));
}

/** The other players in the party, who a stack can be handed to. */
async function otherPlayers(ctx: Ctx, charId: number) {
  return (await playerNames(ctx)).filter((c) => Number(c.id) !== charId);
}

export async function playerPack(ctx: Ctx): Promise<void> {
  const char = await requirePlayer(ctx);
  const charId = Number(char.id);
  const orderIds = await ctx.db.all<{ id: number }>(
    `SELECT c.id FROM carts c WHERE c.character_id = ? AND c.status IN ('submitted','approved','declined')
      ORDER BY COALESCE(c.decided_at, c.submitted_at) DESC LIMIT 8`,
    [charId],
  );
  const orders: CartDetail[] = [];
  for (const { id } of orderIds) {
    const order = await cartDetail(ctx, Number(id));
    if (order) orders.push(order);
  }
  const rows = await withSellable(ctx, charId, await inventoryRows(ctx, charId));
  const shared = await sharesPurse(ctx);
  const mine = 'sa.character_id = ? AND ';
  const view = packView(ctx, {
    char,
    rows,
    carried: await carriedWeight(ctx, charId),
    orders,
    offers: await saleList(ctx, mine + "sa.status IN ('countered','pending')", [charId], "CASE sa.status WHEN 'countered' THEN 0 ELSE 1 END, sa.created_at"),
    sold: await saleList(ctx, mine + "sa.status IN ('sold','rejected','declined')", [charId], 'sa.decided_at DESC', 8),
    shared,
    others: await otherPlayers(ctx, charId),
    coin: await spendableCp(ctx, char),
    stash: shared ? await partyStashRows(ctx) : [],
  });
  await ctx.page(view, 'My pack', 'pack');
}

/** Back to the pack with a message, redrawing the whole page. */
function backToPack(ctx: Ctx, message: string, kind: 'ok' | 'error' = 'ok'): never {
  ctx.flash(message, kind);
  ctx.redirect('/pack');
}

/** Run fn, sending a refusal (UserError) back to the pack as an error. */
async function orBack<T>(ctx: Ctx, fn: () => Promise<T>, message?: (e: UserError) => string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) {
      backToPack(ctx, message ? message(e) : e.message, 'error');
    }
    throw e;
  }
}

/** A stack in this player's own pack, or back to the pack. */
async function ownStack(ctx: Ctx, char: Character, rowId: number) {
  const row = await inventoryRow(ctx, rowId);
  if (!row || Number(row.character_id) !== Number(char.id)) {
    backToPack(ctx, 'That item is no longer in your pack.', 'error');
  }
  return row;
}

/** Answer − or + with the row as it is now and the new "Total carried". */
async function packRowFragment(ctx: Ctx, char: Character, row: StackRow): Promise<never> {
  const charId = Number(char.id);
  const [stack] = await withSellable(ctx, charId, [row]);
  ctx.fragment(html`${packRow(ctx, stack!, await sharesPurse(ctx), await otherPlayers(ctx, charId))}${carriedTotal(char, await carriedWeight(ctx, charId))}`);
}

/** − or + on a stack: use some, or put some back. A stack used up stays on the page at 0, so some can still go back. */
export async function packQty(ctx: Ctx, rowId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const row = await ownStack(ctx, char, rowId);
  const delta = ctx.postDelta() ?? ctx.htmxFail('Change the count by a whole number.');
  const left = await orBack(ctx, () => stepPack(ctx, row, delta, true));
  await packRowFragment(ctx, char, { ...row, quantity: left });
}

/** + on a stack that − used up: its row is gone from the pack, so the item and notes say what to put back. */
export async function packPutBack(ctx: Ctx): Promise<void> {
  const char = await requirePlayer(ctx);
  const qty = ctx.postDelta() ?? 0;
  if (qty < 1) {
    ctx.htmxFail('Put back a whole number of them.');
  }
  const itemId = ctx.postInt('item_id');
  const notes = ctx.postStr('notes');
  await orBack(ctx, () => putBackInPack(ctx, char, itemId, notes, qty));
  const row = (await inventoryRows(ctx, Number(char.id))).find((r) => Number(r.item_id) === itemId && r.notes === notes);
  if (!row) {
    backToPack(ctx, 'That item is no longer in your pack.', 'error');
  }
  await packRowFragment(ctx, char, row);
}

/** Open bundles, such as "Arrows (20)", that were put in the pack before bundles went in as their pieces. */
export async function packUnpack(ctx: Ctx, rowId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const row = await ownStack(ctx, char, rowId);
  const { name, qty, bundle } = await orBack(ctx, () => unpackBundle(ctx, row));
  backToPack(ctx, `Unpacked ${bundle}: ${qty} × ${name} to use one at a time.`);
}

/** Put some of a pack stack in the party stash, for anyone in the party to take. Items on offer to sell stay. */
export async function packToParty(ctx: Ctx, rowId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  if (!(await sharesPurse(ctx))) {
    backToPack(ctx, 'Your party doesn’t share a stash.', 'error');
  }
  const row = await ownStack(ctx, char, rowId);
  const qty = await orBack(ctx, () => packToStash(ctx, row, ctx.postInt('quantity', 1), true));
  backToPack(ctx, `Put ${qty} × ${row.name} in the party stash.`);
}

/** Hand some of a pack stack to another player in the party. Items on offer to sell stay. */
export async function packGive(ctx: Ctx, rowId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const row = await ownStack(ctx, char, rowId);
  const to = await characterById(ctx, ctx.postInt('to'));
  if (!to || to.user_id == null) {
    backToPack(ctx, 'Pick who should get it.', 'error');
  }
  if (Number(to.id) === Number(char.id)) {
    backToPack(ctx, 'That’s already in your pack.', 'error');
  }
  const qty = await orBack(ctx, () => packToPack(ctx, row, Number(to.id), ctx.postInt('quantity', 1), true));
  backToPack(ctx, `Gave ${qty} × ${row.name} to ${to.name}.`);
}

/** Take some of a party stash stack into the pack. */
export async function packTakeFromParty(ctx: Ctx, rowId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  if (!(await sharesPurse(ctx))) {
    backToPack(ctx, 'Your party doesn’t share a stash.', 'error');
  }
  const row = (await partyStashRow(ctx, rowId)) ?? backToPack(ctx, 'Someone has already taken that from the party stash.', 'error');
  const qty = await orBack(ctx, () => stashToPack(ctx, row, char, ctx.postInt('quantity', 1)));
  backToPack(ctx, `Took ${qty} × ${row.name} from the party stash.`);
}

/** One of the player's own sales, or back to the pack if it's someone else's or gone. */
async function playerSale(ctx: Ctx, char: Character, saleId: number): Promise<SaleRow> {
  const sale = await saleDetail(ctx, saleId);
  if (!sale || Number(sale.character_id) !== Number(char.id)) {
    backToPack(ctx, 'That offer is gone.', 'error');
  }
  return sale;
}

/** Offer some of a stack in the pack to the DM, at a price for the lot. */
export async function packSell(ctx: Ctx, rowId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const row = await ownStack(ctx, char, rowId);
  const qty = ctx.postInt('quantity', 1);
  const price = parsePrice(ctx.postStr('price', 40));
  if (price === null || price <= 0 || price > MAX_SALE_CP) {
    backToPack(ctx, 'Name your price, like “8 gp” or “1 gp 5 sp”.', 'error');
  }
  const db = ctx.db;
  await orBack(ctx, () =>
    db.transaction(async () => {
      // Lock the stack first, so two offers sent at once can't both count the same items as free.
      const held = await db.val('SELECT quantity FROM inventory WHERE id = ?' + db.forUpdate, [rowId]);
      if (held == null) {
        throw new UserError('That item is no longer in your pack.');
      }
      const free = Number(held) - ((await offeredQuantities(ctx, Number(char.id))).get(stackKey(Number(row.item_id), row.notes)) ?? 0);
      if (free <= 0) {
        throw new UserError(`All your ${row.name} are already on offer.`);
      }
      if (qty < 1 || qty > free) {
        throw new UserError(free === 1 ? `You can offer 1 ${row.name}.` : `You can offer 1 to ${free} × ${row.name}.`);
      }
      await db.run(
        `INSERT INTO sales (character_id, item_id, notes, quantity, asking_cp, status, player_note, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        [char.id, row.item_id, row.notes, qty, price, ctx.postStr('player_note', 500), now()],
      );
    }),
  );
  backToPack(ctx, `Offered ${qty} × ${row.name} to your DM for ${coins(price)}. Nothing leaves your pack until it’s sold.`);
}

/** Take back an offer the DM hasn't answered yet. */
export async function packSaleWithdraw(ctx: Ctx, saleId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const sale = await playerSale(ctx, char, saleId);
  const { changes } = await ctx.db.run("DELETE FROM sales WHERE id = ? AND status = 'pending'", [saleId]);
  if (!changes) {
    backToPack(ctx, 'Your DM has already answered that offer.', 'error');
  }
  backToPack(ctx, `Withdrew your offer for the ${sale.name}.`);
}

/** Take the DM's counter-offer: the sale goes through at their price. */
export async function packSaleAccept(ctx: Ctx, saleId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const sale = await playerSale(ctx, char, saleId);
  await orBack(
    ctx,
    () => settleSale(ctx, saleId, true, ctx.postInt('offer_cp', -1)),
    (e) => (sale.status === 'countered' ? e.message : 'That counter-offer has been withdrawn or already settled.'),
  );
  backToPack(ctx, `Sold ${Number(sale.quantity)} × ${sale.name} for ${coins(ctx.postInt('offer_cp'))}.`);
}

/** Turn down the DM's counter-offer; the items stay in the pack. */
export async function packSaleDecline(ctx: Ctx, saleId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const sale = await playerSale(ctx, char, saleId);
  const { changes } = await ctx.db.run("UPDATE sales SET status = 'declined', decided_at = ? WHERE id = ? AND status = 'countered'", [now(), saleId]);
  if (!changes) {
    backToPack(ctx, 'That counter-offer has been withdrawn or already settled.', 'error');
  }
  backToPack(ctx, `Turned down the offer for the ${sale.name}. It stays in your pack.`);
}
