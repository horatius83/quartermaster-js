// Loot: hauls the DM hands the party (coin and items), the party's claims on their items, and the loot box of what
// nobody wanted, which the DM sells when they see fit.
//
// A haul starts as a draft. The DM then gives the whole thing to one character, or shares out its coin and opens its
// items to the party, who claim them (all of a stack or some of it) or pass them to the loot box. The DM gives each item
// to whoever should have it, splitting a stack between them however they like (or rolling between rival claims), or puts
// it in the loot box. Once every item is settled the haul is done.
//
// Handing out part of a stack splits it: what was given becomes a settled stack of its own, and the rest stays up for
// claims under the same id.
//
// Everything that moves coin or items locks the campaign first, as the rest of the app does, then the haul.

import { randomInt } from 'node:crypto';
import type { Ctx, TxCtx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { coins } from '../lib/money.js';
import { clip, now } from '../lib/text.js';
import { campaignId } from './campaigns.js';
import { addToInventory, asLanded, type StackRow } from './inventory.js';
import { campaignValues, ITEM_DESCRIPTION, ITEM_PRICE, ITEM_WEIGHT } from './items.js';
import { logInventory, logParty } from './log.js';
import { campaignSharesPurse, lockCampaign, MAX_PURSE_CP } from './purse.js';
import type { Campaign } from './types.js';

export type LootStatus = 'draft' | 'open' | 'done';
export type LineStatus = 'open' | 'given' | 'boxed';
export type ClaimChoice = 'claim' | 'pass';

export interface Loot {
  id: number;
  campaign_id: number;
  name: string;
  coin_cp: number;
  coin_detail: string;
  status: LootStatus;
  created_at: string;
  opened_at: string | null;
  closed_at: string | null;
}

/** A haul in a list, with how many items are in it and how many still wait to be settled (4 potions count as 4). */
export interface LootSummary extends Loot {
  item_count: number;
  open_count: number;
}

export interface LootClaim {
  character_id: number;
  name: string;
  choice: ClaimChoice;
  /** How many of the stack they want, never more than it holds; 0 for a pass. */
  quantity: number;
}

/** A stack in a haul, with its item, and what the party said about it. */
export interface LootLine extends StackRow {
  loot_id: number;
  status: LineStatus;
  given_to: number | null;
  given_name: string;
  claims: LootClaim[];
}

/** The most coin a haul can hold. */
export const MAX_LOOT_CP = 1_000_000_000;

/** A haul's coin_detail when its coin went to the party purse; the views say "went to the party purse". */
export const PARTY_PURSE_DETAIL = 'the party purse';

const LINE_SQL = `SELECT li.id, li.loot_id, li.quantity, li.notes, li.status, li.given_to, li.given_name,
                         i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp,
                         ${ITEM_DESCRIPTION} AS description,
                         cat.name AS category, cat.slug AS category_slug
                    FROM loot_items li
                    JOIN items i ON i.id = li.item_id
                    ${campaignValues('(SELECT campaign_id FROM loot WHERE id = li.loot_id)')}
                    JOIN categories cat ON cat.id = i.category_id`;

// ---- Reading ---------------------------------------------------------------------------------------------------------

/** The current campaign's hauls with one of `statuses`, newest first, the newest `limit` of them if given. */
export async function lootList(ctx: Ctx, statuses: LootStatus[], limit: number | null = null): Promise<LootSummary[]> {
  return ctx.db.all<LootSummary>(
    `SELECT l.*,
            (SELECT COALESCE(SUM(li.quantity), 0) FROM loot_items li WHERE li.loot_id = l.id) AS item_count,
            (SELECT COALESCE(SUM(li.quantity), 0) FROM loot_items li WHERE li.loot_id = l.id AND li.status = 'open') AS open_count
       FROM loot l
      WHERE l.campaign_id = ? AND l.status IN (${statuses.map(() => '?').join(', ')})
      ORDER BY COALESCE(l.closed_at, l.opened_at, l.created_at) DESC, l.id DESC
      ${limit === null ? '' : `LIMIT ${Math.max(1, Math.trunc(limit))}`}`,
    [await campaignId(ctx), ...statuses],
  );
}

/** A haul of the current campaign. Another campaign's reads as not found. */
export async function lootById(ctx: Ctx, id: number): Promise<Loot | null> {
  return ctx.db.one<Loot>('SELECT * FROM loot WHERE id = ? AND campaign_id = ?', [id, await campaignId(ctx)]);
}

/** The stacks of these hauls, by haul, in category order, each with the party's claims. */
export async function lootLines(ctx: Ctx, lootIds: number[]): Promise<Map<number, LootLine[]>> {
  const byLoot = new Map<number, LootLine[]>(lootIds.map((id) => [id, []]));
  if (!lootIds.length) return byLoot;
  const marks = lootIds.map(() => '?').join(', ');
  const lines = await ctx.db.all<Omit<LootLine, 'claims'>>(`${LINE_SQL} WHERE li.loot_id IN (${marks}) ORDER BY cat.sort_order, i.name, li.notes, li.id`, lootIds);
  const claims = await ctx.db.all<LootClaim & { loot_item_id: number; stack: number }>(
    `SELECT lc.loot_item_id, lc.character_id, ch.name, lc.choice, COALESCE(lc.quantity, li.quantity) AS quantity, li.quantity AS stack
       FROM loot_claims lc
       JOIN characters ch ON ch.id = lc.character_id
       JOIN loot_items li ON li.id = lc.loot_item_id
      WHERE li.loot_id IN (${marks})
      ORDER BY ch.name`,
    lootIds,
  );
  const claimsByLine = new Map<number, LootClaim[]>();
  for (const c of claims) {
    const list = claimsByLine.get(Number(c.loot_item_id)) ?? [];
    // The DM may have handed out part of the stack since the claim, so it can't ask for more than what's left.
    const quantity = c.choice === 'claim' ? Math.min(Number(c.quantity), Number(c.stack)) : 0;
    list.push({ character_id: Number(c.character_id), name: c.name, choice: c.choice, quantity });
    claimsByLine.set(Number(c.loot_item_id), list);
  }
  for (const line of lines) {
    byLoot.get(Number(line.loot_id))?.push({ ...line, claims: claimsByLine.get(Number(line.id)) ?? [] });
  }
  return byLoot;
}

/** A stack in a haul of the current campaign, with its claims. */
export async function lootLine(ctx: Ctx, lineId: number): Promise<LootLine | null> {
  const row = await ctx.db.one<{ loot_id: number }>(
    'SELECT li.loot_id FROM loot_items li JOIN loot l ON l.id = li.loot_id WHERE li.id = ? AND l.campaign_id = ?',
    [lineId, await campaignId(ctx)],
  );
  if (!row) return null;
  return (await lootLines(ctx, [Number(row.loot_id)])).get(Number(row.loot_id))?.find((l) => Number(l.id) === lineId) ?? null;
}

/** The current campaign's loot box, as the party stash lists its stacks. */
export async function lootBoxRows(ctx: Ctx): Promise<StackRow[]> {
  return ctx.db.all<StackRow>(
    `SELECT lb.id, lb.quantity, lb.notes, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp,
            ${ITEM_DESCRIPTION} AS description,
            cat.name AS category, cat.slug AS category_slug
       FROM loot_box lb
       JOIN items i ON i.id = lb.item_id
       ${campaignValues('lb.campaign_id')}
       JOIN categories cat ON cat.id = i.category_id
      WHERE lb.campaign_id = ?
      ORDER BY cat.sort_order, i.name, lb.notes`,
    [await campaignId(ctx)],
  );
}

/** Characters of the current campaign with a login, who can claim loot. */
export async function claimants(ctx: Ctx): Promise<{ id: number; name: string }[]> {
  return ctx.db.all('SELECT id, name FROM characters WHERE campaign_id = ? AND user_id IS NOT NULL ORDER BY name', [await campaignId(ctx)]);
}

// ---- Claims on a stack ------------------------------------------------------------------------------------------------

/** The claims (not passes) on a stack. */
export function claimsOn(line: LootLine): LootClaim[] {
  return line.claims.filter((c) => c.choice === 'claim');
}

/** How many of a stack the party claimed between them; more than it holds when it's contested. */
export function claimedCount(line: LootLine): number {
  return claimsOn(line).reduce((sum, c) => sum + c.quantity, 0);
}

/** Whether the party claimed more of a stack than there is. */
export function isContested(line: LootLine): boolean {
  return claimedCount(line) > Number(line.quantity);
}

/**
 * How many of a stack each claimant gets if it's dealt out one at a time, in name order, until everyone has what they
 * claimed or it runs out. Character id → how many.
 */
export function fairSplit(line: LootLine): Map<number, number> {
  const claims = claimsOn(line);
  const shares = new Map(claims.map((c) => [c.character_id, 0]));
  let left = Math.min(Number(line.quantity), claimedCount(line));
  while (left > 0) {
    // As many whole rounds at once as there's enough for, so a stack of thousands doesn't take thousands of rounds.
    const wanting = claims.filter((c) => shares.get(c.character_id)! < c.quantity);
    const each = Math.max(1, Math.floor(left / wanting.length));
    for (const c of wanting) {
      const more = Math.min(each, c.quantity - shares.get(c.character_id)!, left);
      shares.set(c.character_id, shares.get(c.character_id)! + more);
      left -= more;
    }
  }
  return shares;
}

// ---- Counts, for the badges -----------------------------------------------------------------------------------------

/** Open stacks in open hauls that someone has claimed, waiting on the DM to hand them out. */
export async function lootClaimsWaiting(ctx: Ctx): Promise<number> {
  return Number(
    await ctx.db.val(
      `SELECT COUNT(*) FROM loot_items li JOIN loot l ON l.id = li.loot_id
        WHERE l.campaign_id = ? AND l.status = 'open' AND li.status = 'open'
          AND EXISTS (SELECT 1 FROM loot_claims lc WHERE lc.loot_item_id = li.id AND lc.choice = 'claim')`,
      [await campaignId(ctx)],
    ),
  );
}

/** Open stacks in a character's campaign's open hauls they haven't claimed or passed yet. */
export async function lootUnanswered(ctx: Ctx, characterId: number): Promise<number> {
  return Number(
    await ctx.db.val(
      `SELECT COUNT(*) FROM loot_items li
         JOIN loot l ON l.id = li.loot_id
         JOIN characters ch ON ch.campaign_id = l.campaign_id
        WHERE ch.id = ? AND l.status = 'open' AND li.status = 'open'
          AND NOT EXISTS (SELECT 1 FROM loot_claims lc WHERE lc.loot_item_id = li.id AND lc.character_id = ch.id)`,
      [characterId],
    ),
  );
}

// ---- Coin -----------------------------------------------------------------------------------------------------------

/**
 * `total` split as evenly as coppers allow between `ids` (in the order given), the odd coppers one each to the first,
 * as stopping a shared purse splits it.
 */
export function evenShares(total: number, ids: number[]): Map<number, number> {
  const shares = new Map<number, number>();
  if (!ids.length) return shares;
  const each = Math.floor(total / ids.length);
  const odd = total % ids.length;
  ids.forEach((id, i) => shares.set(id, each + (i < odd ? 1 : 0)));
  return shares;
}

/**
 * Pay `shares` (character id → coin) out of loot, logging each as `action` with `detail`. In a campaign sharing its purse
 * the whole lot goes to the party purse instead. Call with the campaign locked (lockCampaign).
 */
async function payShares(ctx: TxCtx, campaign: Campaign, shares: Map<number, number>, action: string, detail: string): Promise<void> {
  const db = ctx.db;
  const total = [...shares.values()].reduce((a, b) => a + b, 0);
  if (total <= 0) return;
  if (campaignSharesPurse(campaign)) {
    if (Number(campaign.purse_cp) + total > MAX_PURSE_CP) {
      throw new UserError('The party purse can’t hold that much coin.');
    }
    await db.run('UPDATE campaigns SET purse_cp = purse_cp + ? WHERE id = ?', [total, campaign.id]);
    await logParty(ctx, Number(campaign.id), action, { coinCp: total, detail });
    return;
  }
  for (const [id, cp] of shares) {
    if (cp <= 0) continue;
    const char = await db.one<{ id: number; name: string; coin_cp: number }>(
      'SELECT id, name, coin_cp FROM characters WHERE id = ? AND campaign_id = ?' + ctx.db.forUpdate,
      [id, campaign.id],
    );
    if (!char) {
      throw new UserError('Someone you picked has left the party. Reload the page.');
    }
    if (Number(char.coin_cp) + cp > MAX_PURSE_CP) {
      throw new UserError(`${char.name}’s purse can’t hold that much coin.`);
    }
    await db.run('UPDATE characters SET coin_cp = coin_cp + ? WHERE id = ?', [cp, id]);
    await logInventory(ctx, id, action, { coinCp: cp, detail });
  }
}

/** Characters of a campaign, by id, in name order, locked: everyone in `ids` that's still in it. */
async function partyMembers(ctx: TxCtx, campaign: number, ids: number[] | null = null): Promise<{ id: number; name: string }[]> {
  const all = await ctx.db.all<{ id: number; name: string }>('SELECT id, name FROM characters WHERE campaign_id = ? ORDER BY name, id' + ctx.db.forUpdate, [
    campaign,
  ]);
  return ids === null ? all : all.filter((c) => ids.includes(Number(c.id)));
}

/** Who got coin, for the haul's record: "Bryn 5 gp, Sela 5 gp". */
function sharesDetail(members: { id: number; name: string }[], shares: Map<number, number>): string {
  return clip(
    members
      .filter((m) => (shares.get(Number(m.id)) ?? 0) > 0)
      .map((m) => `${m.name} ${coins(shares.get(Number(m.id))!)}`)
      .join(', '),
    255,
  );
}

// ---- Hauls ----------------------------------------------------------------------------------------------------------

export async function createLoot(ctx: Ctx, name: string, coinCp: number): Promise<number> {
  const { insertId } = await ctx.db.run("INSERT INTO loot (campaign_id, name, coin_cp, status, created_at) VALUES (?, ?, ?, 'draft', ?)", [
    await campaignId(ctx),
    name,
    coinCp,
    now(),
  ]);
  return Number(insertId);
}

/**
 * Lock a haul of the current campaign inside a transaction, its campaign first, and check it's in one of `statuses`.
 * Returns the campaign and the haul.
 */
export async function lockLoot(ctx: TxCtx, lootId: number, statuses: LootStatus[]): Promise<[Campaign, Loot]> {
  const campaign = await lockCampaign(ctx, await campaignId(ctx));
  const loot = campaign ? await ctx.db.one<Loot>('SELECT * FROM loot WHERE id = ? AND campaign_id = ?' + ctx.db.forUpdate, [lootId, campaign.id]) : null;
  if (!campaign || !loot) {
    throw new UserError('That loot is gone.');
  }
  if (!statuses.includes(loot.status)) {
    throw new UserError(
      loot.status === 'done' ? `${loot.name} has all been handed out.` : loot.status === 'open' ? `${loot.name} has already been shared out.` : `${loot.name} hasn’t been shared out yet.`,
    );
  }
  return [campaign, loot];
}

/** A stack being handed out. */
interface OpenLine {
  id: number;
  item_id: number;
  quantity: number;
  notes: string;
  name: string;
}

/** Lock a stack of a haul, which must still wait to be settled. */
async function lockOpenLine(ctx: TxCtx, loot: Loot, lineId: number): Promise<OpenLine> {
  const line = await ctx.db.one<OpenLine & { status: LineStatus }>(
    `SELECT li.id, li.item_id, li.quantity, li.notes, li.status, i.name FROM loot_items li JOIN items i ON i.id = li.item_id
      WHERE li.id = ? AND li.loot_id = ?` + ctx.db.forUpdate,
    [lineId, loot.id],
  );
  if (!line) {
    throw new UserError('That item is no longer in the loot.');
  }
  if (line.status !== 'open') {
    throw new UserError(`The ${line.name} has already been handed out.`);
  }
  return { ...line, quantity: Number(line.quantity) };
}

/** Add a stack to a draft or open haul, and do `alsoDo` in the same transaction, only if it's added. */
export async function addLootLine(
  ctx: Ctx,
  lootId: number,
  itemId: number,
  qty: number,
  notes: string,
  alsoDo: (ctx: TxCtx) => Promise<void> = async () => {},
): Promise<Loot> {
  return ctx.transaction(async (ctx) => {
    const [, loot] = await lockLoot(ctx, lootId, ['draft', 'open']);
    const same = await ctx.db.one<{ id: number }>("SELECT id FROM loot_items WHERE loot_id = ? AND item_id = ? AND notes = ? AND status = 'open'", [
      lootId,
      itemId,
      notes,
    ]);
    if (same && loot.status === 'draft') {
      await ctx.db.run('UPDATE loot_items SET quantity = quantity + ? WHERE id = ?', [qty, same.id]);
    } else {
      // Once the party can claim, a new stack stays apart, so nobody's claim covers more than they saw.
      await ctx.db.run("INSERT INTO loot_items (loot_id, item_id, quantity, notes, status) VALUES (?, ?, ?, ?, 'open')", [lootId, itemId, qty, notes]);
    }
    await alsoDo(ctx);
    return loot;
  });
}

/** Take an unsettled stack out of a haul. Returns its name. */
export async function removeLootLine(ctx: Ctx, lootId: number, lineId: number): Promise<string> {
  return ctx.transaction(async (ctx) => {
    const [, loot] = await lockLoot(ctx, lootId, ['draft', 'open']);
    const line = await lockOpenLine(ctx, loot, lineId);
    await ctx.db.run('DELETE FROM loot_items WHERE id = ?', [lineId]);
    await closeIfSettled(ctx, loot);
    return line.name;
  });
}

/** Rename a draft haul, or change its coin. */
export async function updateLoot(ctx: Ctx, lootId: number, name: string, coinCp: number): Promise<void> {
  await ctx.transaction(async (ctx) => {
    await lockLoot(ctx, lootId, ['draft']);
    await ctx.db.run('UPDATE loot SET name = ?, coin_cp = ? WHERE id = ?', [name, coinCp, lootId]);
  });
}

/** Throw away a draft haul. Returns its name. */
export async function deleteLoot(ctx: Ctx, lootId: number): Promise<string> {
  return ctx.transaction(async (ctx) => {
    const [, loot] = await lockLoot(ctx, lootId, ['draft']);
    await ctx.db.run('DELETE FROM loot WHERE id = ?', [lootId]);
    return loot.name;
  });
}

/** Mark an open haul done once nothing in it waits to be settled. */
async function closeIfSettled(ctx: TxCtx, loot: Loot): Promise<boolean> {
  if (loot.status !== 'open') return false;
  if ((await ctx.db.val("SELECT 1 FROM loot_items WHERE loot_id = ? AND status = 'open' LIMIT 1", [loot.id])) != null) return false;
  await ctx.db.run("UPDATE loot SET status = 'done', closed_at = ? WHERE id = ?", [now(), loot.id]);
  return true;
}

/** Someone getting some of a stack. */
export interface LootShare {
  id: number;
  name: string;
  quantity: number;
}

/**
 * Give a locked, open stack out to characters' packs, logging each. `shares` mustn't add up to more than the stack.
 * Each share becomes a settled stack of its own, the last of the stack keeping its id; what's left over stays open, or
 * goes in the loot box with `boxRest`. Returns how many were left over.
 */
async function giveLine(ctx: TxCtx, loot: Loot, line: OpenLine, shares: LootShare[], boxRest = false): Promise<number> {
  const db = ctx.db;
  let left = Number(line.quantity);
  for (const { id, name, quantity } of shares) {
    if (quantity <= 0) continue;
    if (quantity > left) {
      throw new Error(`Giving ${quantity} of ${left} left of loot item ${line.id}`);
    }
    const landed = await addToInventory(ctx, Number(id), Number(line.item_id), quantity, line.notes);
    await logInventory(ctx, Number(id), 'loot', { item: landed, qty: landed.qty, notes: line.notes, detail: asLanded('From ' + loot.name, landed) });
    left -= quantity;
    if (left === 0) {
      await db.run("UPDATE loot_items SET quantity = ?, status = 'given', given_to = ?, given_name = ?, decided_at = ? WHERE id = ?", [quantity, id, name, now(), line.id]);
    } else {
      await db.run(
        "INSERT INTO loot_items (loot_id, item_id, quantity, notes, status, given_to, given_name, decided_at) VALUES (?, ?, ?, ?, 'given', ?, ?, ?)",
        [loot.id, line.item_id, quantity, line.notes, id, name, now()],
      );
      await db.run('UPDATE loot_items SET quantity = ? WHERE id = ?', [left, line.id]);
      await answerClaim(ctx, line, Number(id), quantity);
    }
  }
  if (left > 0 && boxRest) {
    await boxLine(ctx, loot, { ...line, quantity: left });
  }
  return left;
}

/**
 * Take what a character was just given off their claim on a stack, so they aren't down for it twice. Once they have all
 * they asked for, they've no more to say about the rest: it counts as a pass, which they can still change.
 */
async function answerClaim(ctx: TxCtx, line: OpenLine, characterId: number, got: number): Promise<void> {
  const claim = await ctx.db.one<{ choice: ClaimChoice; quantity: number | null }>('SELECT choice, quantity FROM loot_claims WHERE loot_item_id = ? AND character_id = ?', [
    line.id,
    characterId,
  ]);
  if (claim?.choice !== 'claim') return;
  const more = Math.min(Number(claim.quantity ?? line.quantity), Number(line.quantity)) - got;
  await ctx.db.run('UPDATE loot_claims SET choice = ?, quantity = ? WHERE loot_item_id = ? AND character_id = ?', [
    more > 0 ? 'claim' : 'pass',
    more > 0 ? more : null,
    line.id,
    characterId,
  ]);
}

/** Put a locked, open stack in the loot box and mark it boxed. */
async function boxLine(ctx: TxCtx, loot: Loot, line: OpenLine): Promise<void> {
  await addToLootBox(ctx, Number(loot.campaign_id), Number(line.item_id), Number(line.quantity), line.notes);
  await ctx.db.run("UPDATE loot_items SET status = 'boxed', decided_at = ? WHERE id = ?", [now(), line.id]);
}

/** Add to a campaign's loot box, stacking as the party stash does. Call with the campaign locked. */
export async function addToLootBox(ctx: TxCtx, campaign: number, itemId: number, qty: number, notes = ''): Promise<void> {
  const existing = await ctx.db.one<{ id: number }>('SELECT id FROM loot_box WHERE campaign_id = ? AND item_id = ? AND notes = ?', [campaign, itemId, notes]);
  if (existing) {
    await ctx.db.run('UPDATE loot_box SET quantity = quantity + ? WHERE id = ?', [qty, existing.id]);
  } else {
    await ctx.db.run('INSERT INTO loot_box (campaign_id, item_id, quantity, notes) VALUES (?, ?, ?, ?)', [campaign, itemId, qty, notes]);
  }
}

/** Give a whole draft haul, coin and items, to one character. Returns the haul. */
export async function giveAllLoot(ctx: Ctx, lootId: number, characterId: number): Promise<[Loot, { id: number; name: string }]> {
  return ctx.transaction(async (ctx) => {
    const [campaign, loot] = await lockLoot(ctx, lootId, ['draft']);
    const [char] = await partyMembers(ctx, Number(campaign.id), [characterId]);
    if (!char) {
      throw new UserError('Pick who gets it.');
    }
    const coin = Number(loot.coin_cp);
    const shares = new Map([[Number(char.id), coin]]);
    await payShares(ctx, campaign, shares, 'loot', 'From ' + loot.name);
    const lines = await ctx.db.all<OpenLine>(
      "SELECT li.id, li.item_id, li.quantity, li.notes, i.name FROM loot_items li JOIN items i ON i.id = li.item_id WHERE li.loot_id = ? AND li.status = 'open'" +
        ctx.db.forUpdate,
      [lootId],
    );
    for (const line of lines) {
      await giveLine(ctx, loot, line, [{ ...char, quantity: Number(line.quantity) }]);
    }
    const detail = coin > 0 ? (campaignSharesPurse(campaign) ? PARTY_PURSE_DETAIL : sharesDetail([char], shares)) : '';
    const at = now();
    await ctx.db.run("UPDATE loot SET status = 'done', coin_detail = ?, opened_at = ?, closed_at = ? WHERE id = ?", [detail, at, at, lootId]);
    return [loot, char];
  });
}

/**
 * Share out a draft haul: its coin split evenly between `recipientIds` (or into the party purse, when the campaign shares
 * one), and its items opened to the party to claim. A haul with no items is done at once. Returns the haul and who got
 * coin.
 */
export async function shareOutLoot(ctx: Ctx, lootId: number, recipientIds: number[]): Promise<[Loot, string]> {
  return ctx.transaction(async (ctx) => {
    const [campaign, loot] = await lockLoot(ctx, lootId, ['draft']);
    const coin = Number(loot.coin_cp);
    let detail = '';
    if (coin > 0) {
      if (campaignSharesPurse(campaign)) {
        await payShares(ctx, campaign, new Map([[0, coin]]), 'loot', 'From ' + loot.name);
        detail = PARTY_PURSE_DETAIL;
      } else {
        const members = await partyMembers(ctx, Number(campaign.id), recipientIds);
        if (!members.length) {
          throw new UserError('Tick who shares the coin.');
        }
        const shares = evenShares(
          coin,
          members.map((m) => Number(m.id)),
        );
        await payShares(ctx, campaign, shares, 'loot', 'Share of ' + loot.name);
        detail = sharesDetail(members, shares);
      }
    }
    const hasItems = (await ctx.db.val("SELECT 1 FROM loot_items WHERE loot_id = ? AND status = 'open' LIMIT 1", [lootId])) != null;
    const at = now();
    await ctx.db.run('UPDATE loot SET status = ?, coin_detail = ?, opened_at = ?, closed_at = ? WHERE id = ?', [
      hasItems ? 'open' : 'done',
      detail,
      at,
      hasItems ? null : at,
      lootId,
    ]);
    return [{ ...loot, status: hasItems ? 'open' : 'done' }, detail];
  });
}

/** How a stack is handed out. */
export type LineSplit =
  /** All of it to one character. */
  | { mode: 'one'; id: number }
  /**
   * These many to each character, of the `of` the DM saw in the stack, the rest going in the loot box with `boxRest`
   * or staying up for claims.
   */
  | { mode: 'shares'; amounts: Map<number, number>; of: number; boxRest: boolean }
  /** A contested stack: its claimants in random order, each getting what they claimed until it runs out. */
  | { mode: 'roll' };

/** What handing out a stack did: who got how many, how many were left over, and whether the haul is now done. */
export interface LineGiven {
  name: string;
  given: LootShare[];
  left: number;
  done: boolean;
}

/** Hand out an open haul's stack. */
export async function giveLootLine(ctx: Ctx, lootId: number, lineId: number, split: LineSplit): Promise<LineGiven> {
  return ctx.transaction(async (ctx) => {
    const [campaign, loot] = await lockLoot(ctx, lootId, ['open']);
    const line = await lockOpenLine(ctx, loot, lineId);
    let amounts: [id: number, quantity: number][];
    if (split.mode === 'one') {
      amounts = [[split.id, line.quantity]];
    } else if (split.mode === 'shares') {
      // Sending the same form twice would otherwise hand out the rest of the stack the same way again.
      if (split.of !== line.quantity) {
        throw new UserError(`There are ${line.quantity} × ${line.name} left now, not ${split.of}. Check the numbers and try again.`);
      }
      amounts = [...split.amounts].filter(([, quantity]) => quantity > 0);
      if (!amounts.length) {
        throw new UserError(`Write how many of the ${line.name} each of them gets.`);
      }
      const total = amounts.reduce((sum, [, quantity]) => sum + quantity, 0);
      if (total > line.quantity) {
        throw new UserError(`That’s ${total} × ${line.name}, but there are only ${line.quantity}.`);
      }
    } else {
      const full = (await lootLines(ctx, [lootId])).get(lootId)!.find((l) => Number(l.id) === lineId)!;
      if (!isContested(full)) {
        throw new UserError(`Nobody is competing for the ${line.name}.`);
      }
      amounts = [];
      let left = line.quantity;
      const waiting = claimsOn(full);
      while (left > 0 && waiting.length) {
        const [next] = waiting.splice(randomInt(waiting.length), 1);
        const quantity = Math.min(next!.quantity, left);
        amounts.push([next!.character_id, quantity]);
        left -= quantity;
      }
    }
    const members = await partyMembers(
      ctx,
      Number(campaign.id),
      amounts.map(([id]) => id),
    );
    if (members.length !== amounts.length) {
      throw new UserError(split.mode === 'one' ? 'Pick who gets it.' : 'Someone you picked has left the party. Reload the page.');
    }
    const given = amounts.map(([id, quantity]) => ({ id, name: members.find((m) => Number(m.id) === id)!.name, quantity }));
    if (split.mode === 'shares') given.sort((a, b) => members.findIndex((m) => Number(m.id) === a.id) - members.findIndex((m) => Number(m.id) === b.id));
    const left = await giveLine(ctx, loot, line, given, split.mode === 'shares' && split.boxRest);
    return { name: line.name, given, left, done: await closeIfSettled(ctx, loot) };
  });
}

/** Put an open haul's stack in the loot box. Returns its name and whether the haul is now done. */
export async function boxLootLine(ctx: Ctx, lootId: number, lineId: number): Promise<[string, boolean]> {
  return ctx.transaction(async (ctx) => {
    const [, loot] = await lockLoot(ctx, lootId, ['open']);
    const line = await lockOpenLine(ctx, loot, lineId);
    await boxLine(ctx, loot, line);
    return [line.name, await closeIfSettled(ctx, loot)];
  });
}

/**
 * Settle what's clear in an open haul: everyone gets what they claimed of each stack that isn't contested, and with
 * `boxUnclaimed` what nobody claimed goes in the loot box. Stacks the party claimed more of than there is wait for the
 * DM. Returns how many items were given and boxed, and whether the haul is now done.
 */
export async function settleLoot(ctx: Ctx, lootId: number, boxUnclaimed: boolean): Promise<{ given: number; boxed: number; done: boolean }> {
  return ctx.transaction(async (ctx) => {
    const [campaign, loot] = await lockLoot(ctx, lootId, ['open']);
    const members = await partyMembers(ctx, Number(campaign.id));
    const lines = (await lootLines(ctx, [lootId])).get(lootId)!.filter((l) => l.status === 'open');
    let given = 0;
    let boxed = 0;
    for (const l of lines) {
      if (isContested(l)) continue;
      const line = { id: Number(l.id), item_id: Number(l.item_id), quantity: Number(l.quantity), notes: l.notes, name: l.name };
      const shares = claimsOn(l)
        .filter((c) => members.some((m) => Number(m.id) === c.character_id))
        .map((c) => ({ id: c.character_id, name: c.name, quantity: c.quantity }));
      const left = await giveLine(ctx, loot, line, shares, boxUnclaimed);
      given += line.quantity - left;
      if (boxUnclaimed) boxed += left;
    }
    return { given, boxed, done: await closeIfSettled(ctx, loot) };
  });
}

/**
 * A player's claim on (or pass of) a stack in an open haul of their campaign; a null `choice` takes back what they said.
 * A claim is for `quantity` of the `of` the player saw in the stack, or with a null `quantity` all of it. Returns the
 * stack's name, how many it holds, and how many they claimed.
 */
export async function setClaim(
  ctx: Ctx,
  char: { id: number; campaign_id: number },
  lineId: number,
  choice: ClaimChoice | null,
  quantity: number | null = null,
  of: number | null = null,
): Promise<{ name: string; stack: number; claimed: number }> {
  return ctx.transaction(async (ctx) => {
    await lockCampaign(ctx, Number(char.campaign_id));
    const line = await ctx.db.one<{ id: number; quantity: number; status: LineStatus; loot_status: LootStatus; name: string }>(
      `SELECT li.id, li.quantity, li.status, l.status AS loot_status, i.name
         FROM loot_items li JOIN loot l ON l.id = li.loot_id JOIN items i ON i.id = li.item_id
        WHERE li.id = ? AND l.campaign_id = ?` + ctx.db.forUpdate,
      [lineId, char.campaign_id],
    );
    if (!line || line.loot_status !== 'open') {
      throw new UserError('That loot is no longer up for grabs.');
    }
    if (line.status !== 'open') {
      throw new UserError(`Your DM has already handed out the ${line.name}.`);
    }
    const stack = Number(line.quantity);
    // Some of it has been handed out since their page was drawn, maybe to them: a number they chose before that would
    // ask for it on top of what they got.
    if (choice === 'claim' && quantity !== null && of !== stack) {
      throw new UserError(`There ${stack === 1 ? 'is' : 'are'} ${stack} × ${line.name} left to claim now. Check how many more you want.`);
    }
    const claimed = choice === 'claim' ? (quantity ?? stack) : 0;
    if (choice === 'claim' && (claimed < 1 || claimed > stack)) {
      throw new UserError(stack === 1 ? `There’s only 1 × ${line.name} to claim.` : `Claim from 1 to ${stack} of the ${line.name}.`);
    }
    await ctx.db.run('DELETE FROM loot_claims WHERE loot_item_id = ? AND character_id = ?', [lineId, char.id]);
    if (choice !== null) {
      await ctx.db.run('INSERT INTO loot_claims (loot_item_id, character_id, choice, quantity, created_at) VALUES (?, ?, ?, ?, ?)', [
        lineId,
        char.id,
        choice,
        choice === 'claim' ? claimed : null,
        now(),
      ]);
    }
    return { name: line.name, stack, claimed };
  });
}

// ---- The loot box ---------------------------------------------------------------------------------------------------

/** A stack in the current campaign's loot box. */
export async function lootBoxRow(ctx: Ctx, rowId: number): Promise<(StackRow & { campaign_id: number }) | null> {
  return ctx.db.one(
    `SELECT lb.id, lb.campaign_id, lb.quantity, lb.notes, i.id AS item_id, i.name, ${ITEM_WEIGHT} AS weight, ${ITEM_PRICE} AS price_cp,
            ${ITEM_DESCRIPTION} AS description,
            cat.name AS category, cat.slug AS category_slug
       FROM loot_box lb
       JOIN items i ON i.id = lb.item_id
       ${campaignValues('lb.campaign_id')}
       JOIN categories cat ON cat.id = i.category_id
      WHERE lb.id = ? AND lb.campaign_id = ?`,
    [rowId, await campaignId(ctx)],
  );
}

/** Hand a whole loot box stack to a character. Returns how many went. */
export async function lootBoxToPack(ctx: Ctx, rowId: number, characterId: number): Promise<[number, string, string]> {
  return ctx.transaction(async (ctx) => {
    const campaign = await lockCampaign(ctx, await campaignId(ctx));
    const row = await ctx.db.one<{ id: number; item_id: number; quantity: number; notes: string; name: string }>(
      'SELECT lb.id, lb.item_id, lb.quantity, lb.notes, i.name FROM loot_box lb JOIN items i ON i.id = lb.item_id WHERE lb.id = ? AND lb.campaign_id = ?' +
        ctx.db.forUpdate,
      [rowId, campaign!.id],
    );
    if (!row) {
      throw new UserError('That is no longer in the loot box.');
    }
    const [char] = await partyMembers(ctx, Number(campaign!.id), [characterId]);
    if (!char) {
      throw new UserError('Pick who should receive it.');
    }
    await ctx.db.run('DELETE FROM loot_box WHERE id = ?', [rowId]);
    const landed = await addToInventory(ctx, Number(char.id), Number(row.item_id), Number(row.quantity), row.notes);
    await logInventory(ctx, Number(char.id), 'loot', { item: landed, qty: landed.qty, notes: row.notes, detail: asLanded('From the loot box', landed) });
    return [landed.qty, landed.name, char.name];
  });
}

/** Throw a loot box stack away. Returns its name. */
export async function removeFromLootBox(ctx: Ctx, rowId: number): Promise<string> {
  return ctx.transaction(async (ctx) => {
    const campaign = await lockCampaign(ctx, await campaignId(ctx));
    const name = await ctx.db.val<string>('SELECT i.name FROM loot_box lb JOIN items i ON i.id = lb.item_id WHERE lb.id = ? AND lb.campaign_id = ?', [rowId, campaign!.id]);
    if (name == null) {
      throw new UserError('That is no longer in the loot box.');
    }
    await ctx.db.run('DELETE FROM loot_box WHERE id = ?', [rowId]);
    return String(name);
  });
}

/** How the proceeds of selling from the loot box are shared. */
export type SaleSplit =
  /** Evenly between these characters. */
  | { mode: 'even'; ids: number[]; priceCp: number | null }
  /** All to one character. */
  | { mode: 'one'; id: number; priceCp: number | null }
  /** These amounts to each character; the sale is for what they add up to. */
  | { mode: 'custom'; amounts: Map<number, number> };

/**
 * Sell loot box stacks and share the proceeds. A null price sells at the catalog's value. In a campaign sharing its
 * purse the proceeds go to the party purse, however they were to be split. Returns what was sold, for what, and who
 * got the coin.
 */
export async function sellLootBox(ctx: Ctx, rowIds: number[], split: SaleSplit): Promise<{ sold: string; total: number; detail: string }> {
  if (!rowIds.length) {
    throw new UserError('Tick what to sell.');
  }
  return ctx.transaction(async (ctx) => {
    const campaign = (await lockCampaign(ctx, await campaignId(ctx)))!;
    const rows = await ctx.db.all<{ id: number; quantity: number; notes: string; name: string; price_cp: number }>(
      `SELECT lb.id, lb.quantity, lb.notes, i.name, ${ITEM_PRICE} AS price_cp FROM loot_box lb JOIN items i ON i.id = lb.item_id
              ${campaignValues('lb.campaign_id')}
        WHERE lb.campaign_id = ? AND lb.id IN (${rowIds.map(() => '?').join(', ')}) ORDER BY i.name` + ctx.db.forUpdate,
      [campaign.id, ...rowIds],
    );
    if (rows.length !== new Set(rowIds).size) {
      throw new UserError('Some of that has already left the loot box. Reload the page.');
    }
    const value = rows.reduce((sum, r) => sum + Number(r.price_cp) * Number(r.quantity), 0);
    const shared = campaignSharesPurse(campaign);
    let shares: Map<number, number>;
    let total: number;
    if (split.mode === 'custom') {
      total = [...split.amounts.values()].reduce((a, b) => a + b, 0);
      shares = split.amounts;
    } else {
      total = split.priceCp ?? value;
      shares = split.mode === 'one' ? new Map([[split.id, total]]) : evenShares(total, split.ids);
    }
    if (total < 0 || total > MAX_LOOT_CP) {
      throw new UserError('That’s more coin than a purse can hold.');
    }
    const members = await partyMembers(ctx, Number(campaign.id), shared ? null : [...shares.keys()]);
    if (!shared && total > 0) {
      if (split.mode === 'even' && !members.length) throw new UserError('Tick who shares the proceeds.');
      if (split.mode === 'one' && !members.length) throw new UserError('Pick who gets the proceeds.');
      if (members.length !== shares.size) throw new UserError('Someone you picked has left the party. Reload the page.');
    }
    if (split.mode === 'even' && !shared) {
      // Split in name order, so the odd coppers go as they do everywhere else.
      shares = evenShares(
        total,
        members.map((m) => Number(m.id)),
      );
    }
    const sold = clip(rows.map((r) => (Number(r.quantity) > 1 ? `${Number(r.quantity)} × ${r.name}` : r.name)).join(', '), 200);
    await ctx.db.run(`DELETE FROM loot_box WHERE id IN (${rows.map(() => '?').join(', ')})`, rows.map((r) => r.id));
    await payShares(ctx, campaign, shared ? new Map([[0, total]]) : shares, 'loot_sale', 'Sold ' + sold);
    const detail = total <= 0 ? '' : shared ? PARTY_PURSE_DETAIL : sharesDetail(members, shares);
    return { sold, total, detail };
  });
}

