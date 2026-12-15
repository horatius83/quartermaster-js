// What the page shell around every full page shows (see views/layout.ts): who's signed in, the DM's campaigns and the
// badges beside the nav links, a player's purse, and the flash messages waiting to be shown.

import { playerCharacter } from '../auth/guards.js';
import { currentUser } from '../auth/session.js';
import type { Ctx, Flash } from '../http/context.js';
import { campaignNames, currentCampaign } from './campaigns.js';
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
      hasAdmin: boolean;
    }
  | {
      role: 'player';
      user: User;
      /** Null for a player login not linked to a character yet. */
      me: {
        character: Character;
        offers: number;
        loot: number;
        /** Carts asking this player to chip in, or null while the party shares a purse and nobody needs to. */
        asking: number | null;
        replies: number;
        coin: number;
        party: boolean;
      } | null;
    };

export interface LayoutData {
  shell: Shell;
  flashes: Flash[];
}

async function shell(ctx: Ctx): Promise<Shell> {
  const user = await currentUser(ctx);
  if (!user) return { role: 'none' };
  if (user.role === 'admin') return { role: 'admin', user };
  if (user.role === 'dm') {
    const [campaigns, campaign] = [await campaignNames(ctx), await currentCampaign(ctx)];
    const [carts, sales, requests, claims, hasAdmin] = await Promise.all([
      pendingCartCount(ctx),
      pendingSaleCount(ctx),
      openRequestCount(ctx),
      lootClaimsWaiting(ctx),
      adminExists(ctx),
    ]);
    return { role: 'dm', user, campaigns, campaign, carts, sales, requests, claims, hasAdmin };
  }
  const character = await playerCharacter(ctx, user);
  if (!character) return { role: 'player', user, me: null };
  const id = Number(character.id);
  const party = await sharesPurse(ctx);
  return {
    role: 'player',
    user,
    me: {
      character,
      offers: await counteredSaleCount(ctx, id),
      loot: await lootUnanswered(ctx, id),
      asking: party ? null : await cartsAskingCount(ctx, id),
      replies: await unseenReplyCount(ctx, id),
      coin: await spendableCp(ctx, character),
      party,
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
