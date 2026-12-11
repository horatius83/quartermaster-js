// Loot: the DM's hauls and loot box, and the player's claims. See repo/loot.ts for how a haul goes.

import { requireDm, requirePlayer } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import { formList } from '../http/form.js';
import { UserError } from '../lib/errors.js';
import { coins, parsePrice } from '../lib/money.js';
import { partyNames } from '../repo/characters.js';
import { categories } from '../repo/items.js';
import {
  addLootLine,
  boxLootLine,
  claimants,
  createLoot,
  deleteLoot,
  giveAllLoot,
  giveLootLine,
  lootBoxRows,
  lootBoxToPack,
  lootById,
  lootLine,
  lootLines,
  lootList,
  MAX_LOOT_CP,
  removeFromLootBox,
  removeLootLine,
  sellLootBox,
  setClaim,
  settleLoot,
  shareOutLoot,
  updateLoot,
  type ClaimChoice,
  type LineGiven,
  type LineSplit,
  PARTY_PURSE_DETAIL,
  type Loot,
  type LootLine,
} from '../repo/loot.js';
import { sharesPurse } from '../repo/purse.js';
import { lootIndexView, lootView } from '../views/dm/loot.js';
import { playerLootView } from '../views/player/loot.js';
import { postedGive } from './inventory.js';

/** Back to `path` with a message. The loot pages' forms are plain (boosted) forms, so the whole page redraws. */
function back(ctx: Ctx, path: string, message: string, kind: 'ok' | 'error' = 'ok'): never {
  ctx.flash(message, kind);
  ctx.redirect(path);
}

/**
 * Run `fn`, sending a refusal (UserError) back to `path` as an error, with the `keep` fields for the page to fill in
 * again (see backWithError).
 */
async function orBack<T>(ctx: Ctx, path: string, fn: () => Promise<T>, keep: readonly string[] = []): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) {
      if (keep.length) ctx.backWithError(path, e.message, keep);
      back(ctx, path, e.message, 'error');
    }
    throw e;
  }
}

/** The coin typed on a haul's form: blank is none, else a price like "120 gp 5 sp". Null when it can't be read. */
function postedCoin(ctx: Ctx): number | null {
  const text = ctx.postStr('coin', 40);
  if (text === '') return 0;
  const cp = parsePrice(text);
  return cp === null || cp < 0 || cp > MAX_LOOT_CP ? null : cp;
}

const COIN_HELP = 'Write the coin like “120 gp” or “3 gp 5 sp”, or leave it blank.';

/** Whole-number ids posted as a list (name[]=…). */
function postedIds(ctx: Ctx, key: string): number[] {
  return formList(ctx.body[key])
    .filter((v) => /^\d+$/.test(v))
    .map(Number);
}

/** What was typed in boxes named by character id (name[12]=…), leaving out the blank ones. */
function postedByCharacter(ctx: Ctx, key: string): Map<number, string> {
  const typed = new Map<number, string>();
  const posted = ctx.body[key];
  if (posted && typeof posted === 'object' && !Array.isArray(posted)) {
    for (const [id, value] of Object.entries(posted as Record<string, unknown>)) {
      const text = typeof value === 'string' ? value.trim() : '';
      if (text !== '' && /^\d+$/.test(id)) typed.set(Number(id), text);
    }
  }
  return typed;
}

type OldInput = ReturnType<Ctx['takeOldInput']>;

const oldText = (old: OldInput, key: string) => (typeof old[key] === 'string' ? old[key] : '');

/** Kept ticked boxes and the like, as ids. */
const oldIds = (old: OldInput, key: string) => new Set(formList(old[key]).map(Number));

/** Kept boxes named by character id (name[12]), by id. */
function oldByCharacter(old: OldInput, name: string): Map<number, string> {
  const kept = new Map<number, string>();
  for (const [key, value] of Object.entries(old)) {
    const id = key.startsWith(name + '[') ? key.slice(name.length + 1, -1) : '';
    if (/^\d+$/.test(id) && typeof value === 'string') kept.set(Number(id), value);
  }
  return kept;
}

/** A whole number as typed, or null when it isn't one. */
function wholeNumber(text: string): number | null {
  return /^\d{1,9}$/.test(text) ? Number(text) : null;
}

async function lootOr404(ctx: Ctx, id: number): Promise<Loot> {
  return (await lootById(ctx, id)) ?? (await ctx.abort(404, 'There’s no such loot.'));
}

async function lineOr404(ctx: Ctx, id: number): Promise<LootLine> {
  return (await lootLine(ctx, id)) ?? (await ctx.abort(404, 'That item is no longer in the loot.'));
}

const lootPath = (id: number) => `/dm/loot/${id}`;

// ---- DM: the list and the loot box ------------------------------------------------------------------------------------

export async function dmLootIndex(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const old = ctx.takeOldInput();
  const view = lootIndexView(ctx, {
    waiting: await lootList(ctx, ['draft', 'open']),
    done: await lootList(ctx, ['done'], 12),
    box: await lootBoxRows(ctx),
    characters: await partyNames(ctx),
    shared: await sharesPurse(ctx),
    old: {
      name: oldText(old, 'name'),
      coin: oldText(old, 'coin'),
      // Each of the sale form's buttons sends a mode, so a kept one says the rest is the sale's.
      sale: oldText(old, 'mode')
        ? { sell: oldIds(old, 'sell'), price: oldText(old, 'price'), share: oldIds(old, 'share'), one: Number(oldText(old, 'one')), amounts: oldByCharacter(old, 'amount') }
        : null,
    },
  });
  await ctx.page(view, 'Loot', 'loot');
}

export async function dmLootCreate(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const name = ctx.postStr('name', 100);
  if (name === '') {
    ctx.backWithError('/dm/loot', 'Give the haul a name, like “The ogre’s chest”.', ['name', 'coin']);
  }
  const coin = postedCoin(ctx) ?? ctx.backWithError('/dm/loot', COIN_HELP, ['name', 'coin']);
  const id = await createLoot(ctx, name, coin);
  back(ctx, lootPath(id), `Started ${name}. Add what the party found, then hand it out.`);
}

/** The sale form's fields, kept when a sale is refused. */
const SALE_FIELDS = ['sell', 'price', 'mode', 'share', 'one', 'amount[key]'];

/** Sell ticked loot box stacks, sharing the proceeds evenly, to one character, or in amounts the DM chose. */
export async function dmLootBoxSell(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const ids = postedIds(ctx, 'sell');
  const mode = ctx.postStr('mode', 10);
  const priceText = ctx.postStr('price', 40);
  const price = priceText === '' ? null : parsePrice(priceText);
  if (priceText !== '' && (price === null || price < 0)) {
    ctx.backWithError('/dm/loot', 'Write the sale price like “40 gp”, or leave it blank to sell at the catalog’s value.', SALE_FIELDS);
  }
  let result;
  if (mode === 'custom') {
    const amounts = new Map<number, number>();
    for (const [id, text] of postedByCharacter(ctx, 'amount')) {
      const cp = parsePrice(text);
      if (cp === null || cp < 0) {
        ctx.backWithError('/dm/loot', 'Write each share like “10 gp” or “2 gp 5 sp”, or leave it blank for nothing.', SALE_FIELDS);
      }
      if (cp > 0) amounts.set(id, cp);
    }
    if (!amounts.size) {
      ctx.backWithError('/dm/loot', 'Write how much each of them gets.', SALE_FIELDS);
    }
    result = await orBack(ctx, '/dm/loot', () => sellLootBox(ctx, ids, { mode: 'custom', amounts }), SALE_FIELDS);
  } else if (mode === 'one') {
    result = await orBack(ctx, '/dm/loot', () => sellLootBox(ctx, ids, { mode: 'one', id: ctx.postInt('one'), priceCp: price }), SALE_FIELDS);
  } else {
    result = await orBack(ctx, '/dm/loot', () => sellLootBox(ctx, ids, { mode: 'even', ids: postedIds(ctx, 'share'), priceCp: price }), SALE_FIELDS);
  }
  const to = result.detail === PARTY_PURSE_DETAIL ? ', into the party purse' : result.detail !== '' ? `: ${result.detail}` : '';
  back(ctx, '/dm/loot', `Sold ${result.sold} for ${coins(result.total)}${to}.`);
}

export async function dmLootBoxGive(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const [qty, name, to] = await orBack(ctx, '/dm/loot', () => lootBoxToPack(ctx, rowId, ctx.postInt('to')));
  back(ctx, '/dm/loot', `Gave ${qty} × ${name} to ${to}.`);
}

export async function dmLootBoxDelete(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const name = await orBack(ctx, '/dm/loot', () => removeFromLootBox(ctx, rowId));
  back(ctx, '/dm/loot', `Threw the ${name} out of the loot box.`);
}

// ---- DM: one haul -------------------------------------------------------------------------------------------------------

export async function dmLoot(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const loot = await lootOr404(ctx, id);
  const old = ctx.takeOldInput();
  const view = lootView(ctx, {
    loot,
    lines: (await lootLines(ctx, [id])).get(id) ?? [],
    characters: await partyNames(ctx),
    claimants: await claimants(ctx),
    shared: await sharesPurse(ctx),
    categories: await categories(ctx),
    old: {
      name: oldText(old, 'name') || null,
      coin: typeof old.coin === 'string' ? old.coin : null,
      split: oldText(old, 'line') ? { line: Number(oldText(old, 'line')), give: oldByCharacter(old, 'give'), box: oldText(old, 'box') === '1' } : null,
    },
  });
  await ctx.page(view, loot.name, 'loot');
}

/** Rename a draft haul or change its coin. */
export async function dmLootUpdate(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const loot = await lootOr404(ctx, id);
  const name = ctx.postStr('name', 100) || loot.name;
  const coin = postedCoin(ctx) ?? ctx.backWithError(lootPath(id), COIN_HELP, ['name', 'coin']);
  await orBack(ctx, lootPath(id), () => updateLoot(ctx, id, name, coin));
  back(ctx, lootPath(id), `Saved ${name}: ${coin > 0 ? coins(coin) : 'no coin'}.`);
}

/** Add an item to a haul, from the give form (an htmx form: its redirect reloads the page). */
export async function dmLootAdd(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const current = await lootOr404(ctx, id);
  // Before postedGive(), which adds a new name to the catalog: a refused add shouldn't leave a catalog item behind.
  if (current.status === 'done') {
    back(ctx, lootPath(id), `${current.name} has all been handed out.`, 'error');
  }
  const [item, qty, notes] = await postedGive(ctx);
  const loot = await orBack(ctx, lootPath(id), () => addLootLine(ctx, id, Number(item.id), qty, notes));
  back(ctx, lootPath(id), `Added ${qty} × ${item.name} to ${loot.name}.`);
}

export async function dmLootDelete(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  await lootOr404(ctx, id);
  const name = await orBack(ctx, lootPath(id), () => deleteLoot(ctx, id));
  back(ctx, '/dm/loot', `Threw away ${name}.`);
}

/** Give a whole draft haul to one character. */
export async function dmLootGiveAll(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  await lootOr404(ctx, id);
  const [loot, char] = await orBack(ctx, lootPath(id), () => giveAllLoot(ctx, id, ctx.postInt('to')));
  back(ctx, lootPath(id), `Gave all of ${loot.name} to ${char.name}.`);
}

/** Share out a draft haul's coin and open its items to the party. */
export async function dmLootShare(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  await lootOr404(ctx, id);
  const [loot, detail] = await orBack(ctx, lootPath(id), () => shareOutLoot(ctx, id, postedIds(ctx, 'share')));
  const coin = detail === PARTY_PURSE_DETAIL ? 'Put the coin in the party purse.' : detail !== '' ? `Shared the coin: ${detail}.` : '';
  back(ctx, lootPath(id), loot.status === 'open' ? `${coin} The party can claim ${loot.name}’s items now.`.trim() : coin || `${loot.name} is handed out.`);
}

/** Give everyone what they claimed of the stacks that aren't contested, and with box=1 put the rest in the loot box. */
export async function dmLootSettle(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const loot = await lootOr404(ctx, id);
  const { given, boxed, done } = await orBack(ctx, lootPath(id), () => settleLoot(ctx, id, ctx.postInt('box') === 1));
  const parts = [given ? `Gave out ${given === 1 ? '1 item' : `${given} items`}` : '', boxed ? `put ${boxed === 1 ? '1 item' : `${boxed} items`} in the loot box` : ''].filter(
    (s) => s !== '',
  );
  const said = parts.length ? parts.join(' and ') + '.' : 'Nothing was clear to settle.';
  back(ctx, lootPath(id), done ? `${said[0]!.toUpperCase()}${said.slice(1)} That’s all of ${loot.name}.` : said[0]!.toUpperCase() + said.slice(1));
}

/** The haul a stack is in, for redirecting back to it. */
async function lineAndPath(ctx: Ctx, lineId: number): Promise<[LootLine, string]> {
  const line = await lineOr404(ctx, lineId);
  return [line, lootPath(Number(line.loot_id))];
}

const allDone = (done: boolean) => (done ? ' That’s the whole haul handed out.' : '');

/** Who got how many of a stack: "Bryn 2, Sela 1". */
const sharesText = (r: LineGiven) => r.given.map((g) => `${g.name} ${g.quantity}`).join(', ');

/** Give a stack to one character (to=12), or as many of it to each as the DM wrote (give[12]=2). */
export async function dmLootLineGive(ctx: Ctx, lineId: number): Promise<void> {
  await requireDm(ctx);
  const [line, path] = await lineAndPath(ctx, lineId);
  let split: LineSplit = { mode: 'one', id: ctx.postInt('to') };
  let keep: string[] = [];
  if (ctx.body.give !== undefined) {
    const amounts = new Map<number, number>();
    const of = ctx.postInt('of');
    // Numbers for a stack that has changed since aren't filled in again: they may be the ones already handed out.
    if (of === Number(line.quantity)) keep = ['line', 'give[key]', 'box'];
    for (const [id, text] of postedByCharacter(ctx, 'give')) {
      amounts.set(id, wholeNumber(text) ?? ctx.backWithError(path, 'Write how many each of them gets as a whole number, or leave it blank for none.', keep));
    }
    split = { mode: 'shares', amounts, of, boxRest: ctx.postInt('box') === 1 };
  }
  const r = await orBack(ctx, path, () => giveLootLine(ctx, Number(line.loot_id), lineId, split), keep);
  if (split.mode === 'one') {
    back(ctx, path, `Gave the ${r.name} to ${r.given[0]!.name}.${allDone(r.done)}`);
  }
  const rest = r.left === 0 ? '' : split.mode === 'shares' && split.boxRest ? ` Put the other ${r.left} in the loot box.` : ` ${r.left} still to hand out.`;
  back(ctx, path, `Gave out the ${r.name}: ${sharesText(r)}.${rest}${allDone(r.done)}`);
}

/** Roll between the claimants of a contested stack. */
export async function dmLootLineRoll(ctx: Ctx, lineId: number): Promise<void> {
  await requireDm(ctx);
  const [line, path] = await lineAndPath(ctx, lineId);
  const r = await orBack(ctx, path, () => giveLootLine(ctx, Number(line.loot_id), lineId, { mode: 'roll' }));
  const only = r.given.length === 1 ? r.given[0]! : null;
  back(ctx, path, `${only ? `The dice chose ${only.name} for the ${r.name}.` : `The dice shared out the ${r.name}: ${sharesText(r)}.`}${allDone(r.done)}`);
}

export async function dmLootLineBox(ctx: Ctx, lineId: number): Promise<void> {
  await requireDm(ctx);
  const [line, path] = await lineAndPath(ctx, lineId);
  const [name, done] = await orBack(ctx, path, () => boxLootLine(ctx, Number(line.loot_id), lineId));
  back(ctx, path, `Put the ${name} in the loot box.${allDone(done)}`);
}

export async function dmLootLineDelete(ctx: Ctx, lineId: number): Promise<void> {
  await requireDm(ctx);
  const [line, path] = await lineAndPath(ctx, lineId);
  const name = await orBack(ctx, path, () => removeLootLine(ctx, Number(line.loot_id), lineId));
  back(ctx, path, `Took the ${name} out of the haul.`);
}

// ---- Player ---------------------------------------------------------------------------------------------------------

export async function playerLoot(ctx: Ctx): Promise<void> {
  const char = await requirePlayer(ctx);
  // The player's own campaign, not a DM's current one: campaignId() follows the signed-in player's character.
  const open = await lootList(ctx, ['open']);
  const lines = await lootLines(
    ctx,
    open.map((l) => Number(l.id)),
  );
  const view = playerLootView(ctx, {
    char,
    hauls: open.reverse().map((loot) => ({ loot, lines: lines.get(Number(loot.id)) ?? [] })),
    box: await lootBoxRows(ctx),
  });
  await ctx.page(view, 'Loot', 'loot');
}

const CHOICES: Record<string, ClaimChoice | null> = { claim: 'claim', pass: 'pass', none: null };

/** Claim a stack or some of it, pass it to the loot box, or take back either. */
export async function playerLootClaim(ctx: Ctx, lineId: number): Promise<void> {
  const char = await requirePlayer(ctx);
  const key = ctx.postStr('choice', 10);
  if (!Object.hasOwn(CHOICES, key)) {
    back(ctx, '/loot', 'Pick whether you want it.', 'error');
  }
  const choice = CHOICES[key] ?? null;
  // No number is the whole stack: a stack of one has no box to type it in.
  const typed = ctx.postStr('quantity', 20);
  const quantity = typed === '' ? null : wholeNumber(typed);
  if (choice === 'claim' && typed !== '' && quantity === null) {
    back(ctx, '/loot', 'Write how many you want as a whole number.', 'error');
  }
  const { name, stack, claimed } = await orBack(ctx, '/loot', () => setClaim(ctx, char, lineId, choice, quantity, ctx.postInt('of')));
  const claimText = stack === 1 ? `You claimed the ${name}.` : `You claimed ${claimed === stack ? `all ${stack}` : `${claimed} of the ${stack}`} × ${name}.`;
  back(ctx, '/loot', choice === 'claim' ? claimText : choice === 'pass' ? `The ${name} can go in the loot box, as far as you’re concerned.` : `Took back your say on the ${name}.`);
}
