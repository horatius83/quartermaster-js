import { requireDm, requirePlayer } from '../auth/guards.js';
import type { Ctx } from '../http/context.js';
import type { Html } from '../lib/html.js';
import { characterById, partyNames } from '../repo/characters.js';
import { partyStashHeld } from '../repo/inventory.js';
import { inventoryLogPage } from '../repo/log.js';
import { sharesPurse } from '../repo/purse.js';
import { dmHistoryView } from '../views/dm/history.js';
import { historyRows, type HistoryRowsOpts } from '../views/partials/history.js';
import { playerHistoryView } from '../views/player/history.js';

/** Whether the DM's history pills offer the party purse: while it's shared, or its stash still holds something. */
async function partyPill(ctx: Ctx): Promise<boolean> {
  return (await sharesPurse(ctx)) || (await partyStashHeld(ctx));
}

/**
 * One page of pack history (characterId null = the whole party; see inventoryLogPage for party). "Show older" asks for
 * just the next rows; otherwise `render` draws the page around them.
 */
async function historyPage(
  ctx: Ctx,
  characterId: number | null,
  path: string,
  party: boolean,
  title: string,
  render: (rows: HistoryRowsOpts) => Promise<Html>,
): Promise<void> {
  const [rows, hasMore] = await inventoryLogPage(ctx, characterId, Math.max(0, ctx.getInt('before')), party);
  // A character's history with the party's in it marks the party's entries; the other views don't need to.
  const opts: HistoryRowsOpts = { rows, hasMore, path, showCharacter: characterId === null && !party, markParty: characterId !== null && party };
  if (ctx.htmxTarget === 'log-more') {
    ctx.fragment(historyRows(ctx, opts));
  }
  await ctx.page(await render(opts), title, 'history');
}

/** Everything that changed in the party's packs and purses. */
export async function dmHistory(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  await historyPage(ctx, null, '/dm/history', false, 'Pack history', async (rows) =>
    dmHistoryView(ctx, { ...rows, char: null, party: false, characters: await partyNames(ctx), partyPill: await partyPill(ctx) }),
  );
}

export async function dmHistoryCharacter(ctx: Ctx, characterId: number): Promise<void> {
  await requireDm(ctx);
  const char = (await characterById(ctx, characterId)) ?? (await ctx.abort(404, 'No such character.'));
  await historyPage(ctx, characterId, `/dm/history/${characterId}`, false, `${char.name}’s history`, async (rows) =>
    dmHistoryView(ctx, { ...rows, char, party: false, characters: await partyNames(ctx), partyPill: await partyPill(ctx) }),
  );
}

/** What went into or out of the party purse and stash. */
export async function dmHistoryParty(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  await historyPage(ctx, null, '/dm/history/party', true, 'Party purse history', async (rows) =>
    dmHistoryView(ctx, { ...rows, char: null, party: true, characters: await partyNames(ctx), partyPill: true }),
  );
}

/** A player's own history, and the party purse and stash's while their campaign shares one. */
export async function playerHistory(ctx: Ctx): Promise<void> {
  const char = await requirePlayer(ctx);
  const party = await sharesPurse(ctx);
  await historyPage(ctx, Number(char.id), '/history', party, 'Pack history', async (rows) => playerHistoryView(ctx, { ...rows, char, party }));
}
