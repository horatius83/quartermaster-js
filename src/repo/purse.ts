import type { Ctx, TxCtx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { coins, coinsFromParts } from '../lib/money.js';
import { currentCampaign, ownerId } from './campaigns.js';
import { logInventory, logParty } from './log.js';
import type { Campaign, Character } from './types.js';

/** The most a sale can ask or be offered, so a purse can't run past what its column holds (10 million gp). */
export const MAX_SALE_CP = 1_000_000_000;
/** The most coin a purse's column holds, a character's or the party's. */
export const MAX_PURSE_CP = 2_147_483_647;

/** The coin a character spends and earns, as SQL over characters ch and campaigns cp. */
export const PURSE_SQL = 'CASE WHEN cp.shared_purse = 1 THEN cp.purse_cp ELSE ch.coin_cp END';

/** Whether the campaign (the current one by default) shares a party purse. */
export async function sharesPurse(ctx: Ctx, campaign?: Pick<Campaign, 'shared_purse'> | null): Promise<boolean> {
  const c = campaign === undefined ? await currentCampaign(ctx) : campaign;
  return Number(c?.shared_purse ?? 0) === 1;
}

/** Whether this campaign row shares a party purse, for code that already has the row. */
export function campaignSharesPurse(campaign: Pick<Campaign, 'shared_purse'>): boolean {
  return Number(campaign.shared_purse) === 1;
}

/**
 * The coin a character can spend: the party purse while their campaign shares one, else their own. Read once per
 * request, since a player's page and its layout both show it; requests that move coin redirect before showing it.
 */
export async function spendableCp(ctx: Ctx, char: Pick<Character, 'id'>): Promise<number> {
  return ctx.remember('spendable:' + char.id, async () =>
    Number(await ctx.db.val(`SELECT ${PURSE_SQL} FROM characters ch JOIN campaigns cp ON cp.id = ch.campaign_id WHERE ch.id = ?`, [char.id])),
  );
}

/**
 * Start or stop sharing one of this DM's campaigns' purse. Starting pools every character's coin in the party purse;
 * stopping splits the party purse evenly between them, the odd coppers going one each to the first in name order. Either
 * way the party stash stays as it is, so what it holds when sharing stops waits there for the DM to hand out. Returns the
 * campaign and how much coin moved. Throws UserError, with a message to show, when it can't.
 */
export async function setSharedPurse(ctx: Ctx, campaignId: number, on: boolean): Promise<[Campaign, number]> {
  const db = ctx.db;
  const owner = await ownerId(ctx);
  return ctx.transaction(async (ctx) => {
    const campaign = await db.one<Campaign>('SELECT * FROM campaigns WHERE id = ? AND owner_user_id = ?' + ctx.db.forUpdate, [campaignId, owner]);
    if (!campaign) {
      throw new UserError('No such campaign.');
    }
    if (campaignSharesPurse(campaign) === on) {
      throw new UserError(on ? `${campaign.name} already shares a party purse.` : `${campaign.name} doesn’t share a party purse.`);
    }
    const chars = await db.all<Character>('SELECT * FROM characters WHERE campaign_id = ? ORDER BY name, id' + ctx.db.forUpdate, [campaignId]);
    const purse = Number(campaign.purse_cp);

    if (on) {
      const moved = chars.reduce((sum, c) => sum + Number(c.coin_cp), 0);
      if (purse + moved > MAX_PURSE_CP) {
        throw new UserError('The party purse can’t hold that much coin.');
      }
      for (const c of chars) {
        const coin = Number(c.coin_cp);
        if (coin > 0) {
          await db.run('UPDATE characters SET coin_cp = 0 WHERE id = ?', [c.id]);
          await logInventory(ctx, Number(c.id), 'move_out', { coinCp: -coin, detail: 'To the party purse' });
          await logParty(ctx, campaignId, 'move_in', { coinCp: coin, detail: 'From ' + c.name });
        }
      }
      // Nobody chips in from a purse of their own now. Drop what they promised toward carts not settled yet, so it can't
      // come back to life if the party stops sharing. Each by its key, so this waits on no cart: approving one locks the
      // cart first and then the campaign, which is locked here.
      const promised = await db.all<{ cart_id: number; character_id: number }>(
        `SELECT p.cart_id, p.character_id FROM cart_pledges p JOIN carts c ON c.id = p.cart_id JOIN characters ch ON ch.id = c.character_id
          WHERE ch.campaign_id = ? AND c.status IN ('open','submitted')`,
        [campaignId],
      );
      for (const p of promised) {
        await db.run('DELETE FROM cart_pledges WHERE cart_id = ? AND character_id = ?', [p.cart_id, p.character_id]);
      }
      await db.run('UPDATE campaigns SET shared_purse = 1, purse_cp = ? WHERE id = ?', [purse + moved, campaignId]);
      return [campaign, moved];
    }

    if (purse > 0 && chars.length === 0) {
      throw new UserError(`There’s nobody in the party to split the purse’s ${coins(purse)} between.`);
    }
    const each = chars.length ? Math.floor(purse / chars.length) : 0;
    const odd = chars.length ? purse % chars.length : 0;
    for (const [i, c] of chars.entries()) {
      const share = each + (i < odd ? 1 : 0);
      if (Number(c.coin_cp) + share > MAX_PURSE_CP) {
        throw new UserError(`${c.name}’s purse can’t hold their share.`);
      }
      if (share > 0) {
        await db.run('UPDATE characters SET coin_cp = coin_cp + ? WHERE id = ?', [share, c.id]);
        await logParty(ctx, campaignId, 'move_out', { coinCp: -share, detail: 'To ' + c.name });
        await logInventory(ctx, Number(c.id), 'move_in', { coinCp: share, detail: 'Their share of the party purse' });
      }
    }
    await db.run('UPDATE campaigns SET shared_purse = 0, purse_cp = 0 WHERE id = ?', [campaignId]);
    return [campaign, purse];
  });
}

/**
 * Lock a campaign's row inside a transaction. Everything that moves coin or stash items locks the campaign first,
 * before any character or stack, so they queue up in one order instead of deadlocking.
 */
export function lockCampaign(ctx: TxCtx, id: number): Promise<Campaign | null> {
  return ctx.db.one<Campaign>('SELECT * FROM campaigns WHERE id = ?' + ctx.db.forUpdate, [id]);
}

/** Set the coin in a campaign's party purse. */
export async function setPartyPurse(ctx: Ctx, campaignId: number, cp: number): Promise<void> {
  await ctx.db.run('UPDATE campaigns SET purse_cp = ? WHERE id = ?', [cp, campaignId]);
}

/** The purse lockPurse() locked: the character, whether their campaign shares its purse, and the coin that counts. */
export interface LockedPurse {
  char: Character;
  shared: boolean;
  campaignId: number;
  coin: number;
}

/**
 * Lock the purse a character's coin comes from and goes to, inside a transaction: their campaign's row, then theirs,
 * the order everything that moves coin locks them in.
 */
export async function lockPurse(ctx: TxCtx, characterId: number): Promise<LockedPurse> {
  const db = ctx.db;
  const campaign = await lockCampaign(ctx, Number(await db.val('SELECT campaign_id FROM characters WHERE id = ?', [characterId])));
  const char = await db.one<Character>('SELECT * FROM characters WHERE id = ?' + ctx.db.forUpdate, [characterId]);
  if (!campaign || !char) {
    throw new UserError('That character has left the party.');
  }
  const shared = campaignSharesPurse(campaign);
  return { char, shared, campaignId: Number(campaign.id), coin: shared ? Number(campaign.purse_cp) : Number(char.coin_cp) };
}

/**
 * The change the DM typed into a coin form (coinFields): what it says now minus what it showed, so coin spent
 * meanwhile isn't overwritten. Null when the form had no coin fields, as a sheet drawn while the purse was shared.
 */
export function postedCoinDelta(ctx: Ctx): number | null {
  if (ctx.body.gp == null || ctx.body.coin_was == null) {
    return null;
  }
  return coinsFromParts(ctx.postInt('gp'), ctx.postInt('sp'), ctx.postInt('cp')) - ctx.postInt('coin_was');
}

/** A purse holding `current` after postedCoinDelta()'s `delta`, kept within what a purse holds. */
export function purseAfter(current: number, delta: number | null): number {
  return delta === null ? current : Math.min(MAX_PURSE_CP, Math.max(0, current + delta));
}

/**
 * Add `cp` (negative takes) to the purse lockPurse() locked, and log it: on the character with detail, or on the party
 * with partyDetail, which says who it was for.
 */
export async function changePurse(ctx: TxCtx, purse: LockedPurse, cp: number, action: string, detail: string, partyDetail: string): Promise<void> {
  if (purse.shared) {
    await ctx.db.run('UPDATE campaigns SET purse_cp = purse_cp + ? WHERE id = ?', [cp, purse.campaignId]);
    await logParty(ctx, purse.campaignId, action, { coinCp: cp, detail: partyDetail });
  } else {
    await ctx.db.run('UPDATE characters SET coin_cp = coin_cp + ? WHERE id = ?', [cp, purse.char.id]);
    await logInventory(ctx, Number(purse.char.id), action, { coinCp: cp, detail });
  }
}
