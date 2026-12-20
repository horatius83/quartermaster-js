// The player's own pack: using things up, unpacking bundles of ammunition, offering stacks for sale and answering the
// DM's counter-offers, handing things to others in the party, and the party stash.

import { Halt, type Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins, parsePrice } from '../lib/money.js';
import { recentOrders } from '../repo/carts.js';
import { campaignPacksOpen, currentCampaign } from '../repo/campaigns.js';
import { characterById, otherPlayerCharacters, playerNames } from '../repo/characters.js';
import {
  carriedWeight,
  inventoryRow,
  inventoryRows,
  isPinned,
  offeredQuantities,
  otherPlayersPackRows,
  PACK_SORTS,
  packRows,
  packToPack,
  packToStash,
  partyStashRow,
  partyStashRows,
  putBackInPack,
  setPinned,
  SORT_DIRS,
  stackKey,
  stashToPack,
  stepPack,
  unpackBundle,
  type PackSort,
  type SortDir,
  type PinnedStackRow,
  type StackRow,
} from '../repo/inventory.js';
import { packCsv } from '../repo/pack-csv.js';
import { MAX_SALE_CP, sharesPurse, spendableCp } from '../repo/purse.js';
import { declineCounterOffer, offerForSale, openSalesOf, saleDetail, type SaleRow, settledSalesOf, settleSale, withdrawSale } from '../repo/sales.js';
import type { Character } from '../repo/types.js';
import { carriedTotal } from '../views/partials/pack.js';
import { packRow, packView, type PackStack } from '../views/player/pack.js';
import { partyView } from '../views/player/party.js';

/** Stacks with how many of each aren't on offer to sell. */
async function withSellable(ctx: Ctx, charId: number, rows: PinnedStackRow[]): Promise<PackStack[]> {
  const offered = await offeredQuantities(ctx, charId);
  return rows.map((r) => ({ ...r, sellable: Math.max(0, Number(r.quantity) - (offered.get(stackKey(Number(r.item_id), r.notes)) ?? 0)) }));
}

/** The other players in the party, who a stack can be handed to. */
async function otherPlayers(ctx: Ctx, charId: number) {
  return (await playerNames(ctx)).filter((c) => Number(c.id) !== charId);
}

/**
 * How to sort the pack: as ?sort= and ?dir= ask (a column on its own goes descending), which is then remembered for the
 * rest of the session, or as last chosen. To begin with, by category in the catalog's order.
 */
function packSort(ctx: Ctx): { sort: PackSort; dir: SortDir } {
  const asked = ctx.getStr('sort');
  if ((PACK_SORTS as readonly string[]).includes(asked)) {
    const dir = ctx.getStr('dir');
    ctx.session.pack_sort = asked as PackSort;
    ctx.session.pack_dir = (SORT_DIRS as readonly string[]).includes(dir) ? (dir as SortDir) : 'desc';
  }
  const sort = ctx.session.pack_sort ?? 'category';
  // A sort saved before there were directions went the way its column went then: weight heaviest first, the rest ascending.
  return { sort, dir: ctx.session.pack_dir ?? (sort === 'weight' ? 'desc' : 'asc') };
}

export async function playerPack(ctx: Ctx): Promise<void> {
  const char = ctx.character;
  const charId = Number(char.id);
  const orders = await recentOrders(ctx, charId);
  const { sort, dir } = packSort(ctx);
  const rows = await withSellable(ctx, charId, await packRows(ctx, charId, sort, dir));
  const shared = await sharesPurse(ctx);
  const view = packView(ctx, {
    char,
    rows,
    sort,
    dir,
    carried: await carriedWeight(ctx, charId),
    orders,
    offers: await openSalesOf(ctx, charId),
    sold: await settledSalesOf(ctx, charId, 8),
    shared,
    others: await otherPlayers(ctx, charId),
    coin: await spendableCp(ctx, char),
    stash: shared ? await partyStashRows(ctx) : [],
  });
  await ctx.page(view, 'My pack', 'pack');
}

/** The pack as a CSV file to download, in the catalog's category order, which the DM can import into a pack. */
export async function playerPackCsv(ctx: Ctx): Promise<void> {
  const char = ctx.character;
  const slug = char.name.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'my';
  ctx.res
    .type('text/csv; charset=utf-8')
    .set('Content-Disposition', `attachment; filename="${slug}-pack.csv"`)
    // A byte order mark, so Excel reads it as UTF-8 and the curly quotes and accents come through.
    .send('\uFEFF' + packCsv(await inventoryRows(ctx, Number(char.id))));
  throw new Halt();
}

/** The other players' packs, to look at, while the DM lets the party see them. */
export async function playerParty(ctx: Ctx): Promise<void> {
  if (!campaignPacksOpen(await currentCampaign(ctx))) {
    await ctx.abort(404, 'Your DM keeps each pack to its own player in this campaign.');
  }
  const me = Number(ctx.character.id);
  const rows = await otherPlayersPackRows(ctx, me);
  const packs = (await otherPlayerCharacters(ctx, me)).map((char) => {
    const pack = rows.get(Number(char.id)) ?? [];
    return { char, rows: pack, carried: pack.reduce((sum, r) => sum + Number(r.weight) * Number(r.quantity), 0) };
  });
  await ctx.page(partyView(packs), 'Party', 'party');
}

/** Back to the pack with a message, redrawing the whole page. */
function backToPack(ctx: Ctx, message: string, kind: 'ok' | 'error' = 'ok'): never {
  ctx.flash(message, kind);
  ctx.redirect('/pack');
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
  const pinned = (await isPinned(ctx, charId, Number(row.item_id), row.notes)) ? 1 : 0;
  const [stack] = await withSellable(ctx, charId, [{ ...row, pinned }]);
  ctx.fragment(html`${packRow(ctx, stack!, await sharesPurse(ctx), await otherPlayers(ctx, charId))}${carriedTotal(char, await carriedWeight(ctx, charId))}`);
}

/** − or + on a stack: use some, or put some back. A stack used up stays on the page at 0, so some can still go back. */
export async function packQty(ctx: Ctx, rowId: number): Promise<void> {
  const char = ctx.character;
  const row = await ownStack(ctx, char, rowId);
  const delta = ctx.postDelta() ?? ctx.htmxFail('Change the count by a whole number.');
  const left = await ctx.orBack('/pack', () => stepPack(ctx, row, delta, true));
  await packRowFragment(ctx, char, { ...row, quantity: left });
}

/** + on a stack that − used up: its row is gone from the pack, so the item and notes say what to put back. */
export async function packPutBack(ctx: Ctx): Promise<void> {
  const char = ctx.character;
  const qty = ctx.postDelta() ?? 0;
  if (qty < 1) {
    ctx.htmxFail('Put back a whole number of them.');
  }
  const itemId = ctx.postInt('item_id');
  const notes = ctx.postStr('notes');
  await ctx.orBack('/pack', () => putBackInPack(ctx, char, itemId, notes, qty));
  const row = (await packRows(ctx, Number(char.id))).find((r) => Number(r.item_id) === itemId && r.notes === notes);
  if (!row) {
    backToPack(ctx, 'That item is no longer in your pack.', 'error');
  }
  await packRowFragment(ctx, char, row);
}

/** Pin a stack to the top of the pack, or unpin it. */
export async function packPin(ctx: Ctx, rowId: number): Promise<void> {
  const char = ctx.character;
  const row = await ownStack(ctx, char, rowId);
  const pin = ctx.postInt('pinned') === 1;
  await ctx.orBack('/pack', () => setPinned(ctx, row, pin));
  backToPack(ctx, pin ? `Pinned ${row.name} to the top of your pack.` : `Unpinned ${row.name}.`);
}

/** Open bundles, such as "Arrows (20)", that were put in the pack before bundles went in as their pieces. */
export async function packUnpack(ctx: Ctx, rowId: number): Promise<void> {
  const char = ctx.character;
  const row = await ownStack(ctx, char, rowId);
  const { name, qty, bundle } = await ctx.orBack('/pack', () => unpackBundle(ctx, row));
  backToPack(ctx, `Unpacked ${bundle}: ${qty} × ${name} to use one at a time.`);
}

/** Put some of a pack stack in the party stash, for anyone in the party to take. Items on offer to sell stay. */
export async function packToParty(ctx: Ctx, rowId: number): Promise<void> {
  const char = ctx.character;
  if (!(await sharesPurse(ctx))) {
    backToPack(ctx, 'Your party doesn’t share a stash.', 'error');
  }
  const row = await ownStack(ctx, char, rowId);
  const qty = await ctx.orBack('/pack', () => packToStash(ctx, row, ctx.postInt('quantity', 1), true));
  backToPack(ctx, `Put ${qty} × ${row.name} in the party stash.`);
}

/** Hand some of a pack stack to another player in the party. Items on offer to sell stay. */
export async function packGive(ctx: Ctx, rowId: number): Promise<void> {
  const char = ctx.character;
  const row = await ownStack(ctx, char, rowId);
  const to = await characterById(ctx, ctx.postInt('to'));
  if (!to || to.user_id == null) {
    backToPack(ctx, 'Pick who should get it.', 'error');
  }
  if (Number(to.id) === Number(char.id)) {
    backToPack(ctx, 'That’s already in your pack.', 'error');
  }
  const qty = await ctx.orBack('/pack', () => packToPack(ctx, row, Number(to.id), ctx.postInt('quantity', 1), true));
  backToPack(ctx, `Gave ${qty} × ${row.name} to ${to.name}.`);
}

/** Take some of a party stash stack into the pack. */
export async function packTakeFromParty(ctx: Ctx, rowId: number): Promise<void> {
  const char = ctx.character;
  if (!(await sharesPurse(ctx))) {
    backToPack(ctx, 'Your party doesn’t share a stash.', 'error');
  }
  const row = (await partyStashRow(ctx, rowId)) ?? backToPack(ctx, 'Someone has already taken that from the party stash.', 'error');
  const qty = await ctx.orBack('/pack', () => stashToPack(ctx, row, char, ctx.postInt('quantity', 1)));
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
  const char = ctx.character;
  const row = await ownStack(ctx, char, rowId);
  const qty = ctx.postInt('quantity', 1);
  const price = parsePrice(ctx.postStr('price', 40));
  if (price === null || price <= 0 || price > MAX_SALE_CP) {
    backToPack(ctx, 'Name your price, like “8 gp” or “1 gp 5 sp”.', 'error');
  }
  await ctx.orBack('/pack', () =>
    ctx.db.transaction(() => offerForSale(ctx, Number(char.id), { ...row, id: rowId }, qty, price, ctx.postStr('player_note', 500))),
  );
  backToPack(ctx, `Offered ${qty} × ${row.name} to your DM for ${coins(price)}. Nothing leaves your pack until it’s sold.`);
}

/** Take back an offer the DM hasn't answered yet. */
export async function packSaleWithdraw(ctx: Ctx, saleId: number): Promise<void> {
  const char = ctx.character;
  const sale = await playerSale(ctx, char, saleId);
  if (!(await withdrawSale(ctx, saleId))) {
    backToPack(ctx, 'Your DM has already answered that offer.', 'error');
  }
  backToPack(ctx, `Withdrew your offer for the ${sale.name}.`);
}

/** Take the DM's counter-offer: the sale goes through at their price. */
export async function packSaleAccept(ctx: Ctx, saleId: number): Promise<void> {
  const char = ctx.character;
  const sale = await playerSale(ctx, char, saleId);
  try {
    await settleSale(ctx, saleId, true, ctx.postInt('offer_cp', -1));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    // An offer that wasn't countered when the page loaded can only be refused because the counter-offer went.
    backToPack(ctx, sale.status === 'countered' ? e.message : 'That counter-offer has been withdrawn or already settled.', 'error');
  }
  backToPack(ctx, `Sold ${Number(sale.quantity)} × ${sale.name} for ${coins(ctx.postInt('offer_cp'))}.`);
}

/** Turn down the DM's counter-offer; the items stay in the pack. */
export async function packSaleDecline(ctx: Ctx, saleId: number): Promise<void> {
  const char = ctx.character;
  const sale = await playerSale(ctx, char, saleId);
  if (!(await declineCounterOffer(ctx, saleId))) {
    backToPack(ctx, 'That counter-offer has been withdrawn or already settled.', 'error');
  }
  backToPack(ctx, `Turned down the offer for the ${sale.name}. It stays in your pack.`);
}
