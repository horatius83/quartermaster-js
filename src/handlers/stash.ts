// The party purse and stash of a campaign that shares one (see setSharedPurse). The DM edits the purse and hands out,
// adds or takes away stash items here, as on a pack. Once sharing stops, the page stays until the stash is empty.

import { requireDm } from '../auth/guards.js';
import { headerJson, type Ctx } from '../http/context.js';
import { UserError } from '../lib/errors.js';
import { html } from '../lib/html.js';
import { coins } from '../lib/money.js';
import { campaignId } from '../repo/campaigns.js';
import { characterById, partyNames } from '../repo/characters.js';
import { addToPartyStash, landedAs, lockedStackQty, partyPurse, partyStashRow, partyStashRows, stashToPack, stepStack, takeFromStack, type StashRow } from '../repo/inventory.js';
import { categories } from '../repo/items.js';
import { logParty } from '../repo/log.js';
import { campaignSharesPurse, lockCampaign, postedCoinDelta, purseAfter, sharesPurse } from '../repo/purse.js';
import { partyPurseForm, partyStashView } from '../views/dm/party-stash.js';
import { inventoryBody, inventoryRow } from '../views/partials/pack.js';
import { orFail, postedGive } from './inventory.js';

/** The party stash page, while the campaign shares a purse or its stash still holds something. */
export async function dmPartyStash(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const purse = await partyPurse(ctx);
  const shared = await sharesPurse(ctx);
  if (!shared && !purse.stacks) {
    ctx.flash('This campaign doesn’t share a party purse. Turn it on under Campaigns.');
    ctx.redirect('/dm/campaigns');
  }
  const view = partyStashView(ctx, { characters: await partyNames(ctx), rows: await partyStashRows(ctx), purse, shared, categories: await categories(ctx) });
  await ctx.page(view, 'Party stash', 'inventory');
}

/** Save the party purse, applying the change from what the form showed, as a character's sheet does. */
export async function dmPartyStashPurse(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const delta = postedCoinDelta(ctx);
  const id = await campaignId(ctx);
  const coin = await orFail(ctx, () =>
    ctx.db.transaction(async () => {
      const campaign = await lockCampaign(ctx, id);
      if (!campaign || !campaignSharesPurse(campaign)) {
        throw new UserError('This campaign no longer shares a party purse.');
      }
      const current = Number(campaign.purse_cp);
      const after = purseAfter(current, delta);
      await ctx.db.run('UPDATE campaigns SET purse_cp = ? WHERE id = ?', [after, campaign.id]);
      await logParty(ctx, Number(campaign.id), 'coin', { coinCp: after - current });
      return after;
    }),
  );
  ctx.toast(`Saved the party purse: ${coins(coin)}.`);
  ctx.fragment(partyPurseForm(ctx, coin));
}

export async function dmPartyStashGive(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  if (!(await sharesPurse(ctx))) {
    ctx.htmxFail('This campaign doesn’t share a party purse.');
  }
  const [item, qty, notes] = await postedGive(ctx);
  const id = await campaignId(ctx);
  const landed = await ctx.db.transaction(async () => {
    await lockCampaign(ctx, id);
    const landed = await addToPartyStash(ctx, id, Number(item.id), qty, notes);
    await logParty(ctx, id, 'give', { item: landed, qty: landed.qty, notes, detail: landedAs(landed) });
    return landed;
  });
  ctx.toast(`Put ${landed.qty} × ${landed.name} in the party stash.`);
  ctx.res.set('HX-Trigger-After-Swap', headerJson({ 'qm-reset': { form: '#give-form' } }));
  ctx.fragment(inventoryBody(ctx, { rows: await partyStashRows(ctx), others: await partyNames(ctx), stash: true, filtered: false, shared: true }));
}

/** A stash stack in this campaign, or a 404. */
async function stashRowOr404(ctx: Ctx, rowId: number): Promise<StashRow> {
  return (await partyStashRow(ctx, rowId)) ?? (await ctx.abort(404, 'That item is no longer in the party stash.'));
}

export async function dmStashQty(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const row = await stashRowOr404(ctx, rowId);
  const delta = ctx.postDelta() ?? ctx.htmxFail('Change the count by a whole number.');
  const left = await orFail(ctx, () =>
    ctx.db.transaction(async () => {
      // The campaign before the stack, as everything that moves items locks them: see lockPack in repo/inventory.ts.
      await lockCampaign(ctx, Number(row.campaign_id));
      const held = await lockedStackQty(ctx, 'party_items', rowId);
      const n = await stepStack(ctx, 'party_items', rowId, delta, held);
      await logParty(ctx, Number(row.campaign_id), 'adjust', { item: row, qty: n - held, notes: row.notes });
      return n;
    }),
  );
  const now = left > 0 ? await partyStashRow(ctx, rowId) : null;
  ctx.fragment(now ? inventoryRow(ctx, now, { characters: await partyNames(ctx), stash: true, shared: await sharesPurse(ctx) }) : html``);
}

export async function dmStashDelete(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const row = await stashRowOr404(ctx, rowId);
  await orFail(ctx, () =>
    ctx.db.transaction(async () => {
      const qty = await takeFromStack(ctx, 'party_items', Number(row.id), null);
      await logParty(ctx, Number(row.campaign_id), 'remove', { item: row, qty: -qty, notes: row.notes });
    }),
  );
  ctx.toast(`Removed ${row.name} from the party stash.`);
  ctx.fragment(html``);
}

/** Hand a whole stash stack to a character. */
export async function dmStashMove(ctx: Ctx, rowId: number): Promise<void> {
  await requireDm(ctx);
  const row = await stashRowOr404(ctx, rowId);
  const to = (await characterById(ctx, ctx.postInt('to'))) ?? ctx.htmxFail('Pick who should receive it.');
  const qty = await orFail(ctx, () => stashToPack(ctx, row, to, null));
  ctx.toast(`Gave ${qty} × ${row.name} to ${to.name}.`);
  ctx.fragment(html``);
}
