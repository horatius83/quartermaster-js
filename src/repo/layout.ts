// What the page shell around every full page shows (see views/layout.ts): who's signed in, the DM's campaigns and the
// badges beside the nav links, a player's purse, and the flash messages waiting to be shown.

import { playerCharacter } from '../auth/guards.js';
import { currentUser } from '../auth/session.js';
import type { Ctx, Flash } from '../http/context.js';
import { campaignNames, campaignPacksOpen, currentCampaign } from './campaigns.js';
import { loginCharacters } from './characters.js';
import { pendingJoinCount } from './joins.js';
import { counteredSaleCount, openRequestCount, pendingCartCount, pendingSaleCount, unseenReplyCount } from './counts.js';
import { lootClaimsWaiting, lootUnanswered } from './loot.js';
import { cartsAskingCount } from './pools.js';
import { sharesPurse, spendableCp } from './purse.js';
import type { Campaign, Character, User } from './types.js';
import { adminExists } from './users.js';

export type Shell =
  | { role: 'none' }
  | { role: 'admin'; user: User }
  | {
      role: 'dm';
      user: User;
      campaigns: { id: number; name: string }[];
      campaign: Campaign | null;
      carts: number;
      sales: number;
      requests: number;
      claims: number;
      /** Players asking to join the campaign. */
      joins: number;
      hasAdmin: boolean;
    }
  | {
      role: 'player';
      user: User;
      /** What waits on the player's characters in their other campaigns. */
      elsewhere: number;
      /** Null for a player login not linked to a character yet. */
      me: {
        character: Character;
        /** The campaign the character is in. */
        campaign: string;
        offers: number;
        loot: number;
        /** Carts asking this player to chip in, or null while the party shares a purse and nobody needs to. */
        asking: number | null;
        replies: number;
        coin: number;
        party: boolean;
        /** Whether the DM lets the players see each other's packs. */
        packsOpen: boolean;
      } | null;
    };

export interface LayoutData {
  shell: Shell;
  flashes: Flash[];
}

/**
 * What waits on each of a player's characters: counter-offers, DM replies not seen yet and loot not answered, by
 * character id. The top bar's badges only count the character being played, so these show the rest.
 */
export async function waitingByCharacter(ctx: Ctx, characterIds: number[]): Promise<Map<number, number>> {
  const waiting = new Map<number, number>();
  for (const id of characterIds) {
    const counts = await Promise.all([counteredSaleCount(ctx, id), unseenReplyCount(ctx, id), lootUnanswered(ctx, id)]);
    waiting.set(id, counts.reduce((a, b) => a + b, 0));
  }
  return waiting;
}

/** What waits on the player's characters in their other campaigns, for the Campaigns link's badge. */
async function waitingElsewhere(ctx: Ctx, userId: number, playing: number | null): Promise<number> {
  const others = (await loginCharacters(ctx, userId)).map((c) => Number(c.id)).filter((id) => id !== playing);
  return [...(await waitingByCharacter(ctx, others)).values()].reduce((a, b) => a + b, 0);
}

async function shell(ctx: Ctx): Promise<Shell> {
  const user = await currentUser(ctx);
  if (!user) return { role: 'none' };
  if (user.role === 'admin') return { role: 'admin', user };
  if (user.role === 'dm') {
    const [campaigns, campaign] = [await campaignNames(ctx), await currentCampaign(ctx)];
    const [carts, sales, requests, claims, joins, hasAdmin] = await Promise.all([
      pendingCartCount(ctx),
      pendingSaleCount(ctx),
      openRequestCount(ctx),
      lootClaimsWaiting(ctx),
      pendingJoinCount(ctx),
      adminExists(ctx),
    ]);
    return { role: 'dm', user, campaigns, campaign, carts, sales, requests, claims, joins, hasAdmin };
  }
  const character = await playerCharacter(ctx, user);
  const elsewhere = await waitingElsewhere(ctx, user.id, character ? Number(character.id) : null);
  if (!character) return { role: 'player', user, elsewhere, me: null };
  const id = Number(character.id);
  const party = await sharesPurse(ctx);
  const campaign = await currentCampaign(ctx);
  return {
    role: 'player',
    user,
    elsewhere,
    me: {
      character,
      campaign: campaign?.name ?? '',
      offers: await counteredSaleCount(ctx, id),
      loot: await lootUnanswered(ctx, id),
      asking: party ? null : await cartsAskingCount(ctx, id),
      replies: await unseenReplyCount(ctx, id),
      coin: await spendableCp(ctx, character),
      party,
      packsOpen: campaignPacksOpen(campaign),
    },
  };
}

/** Everything the page shell needs. Takes the flash messages, so a page shows each one once. */
export async function layoutData(ctx: Ctx): Promise<LayoutData> {
  const data = { shell: await shell(ctx), flashes: [] as Flash[] };
  // Read the flashes last, so ones queued while looking up the rest still show.
  data.flashes = ctx.takeFlashes();
  return data;
}
