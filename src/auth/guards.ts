// Who may use a route. Every route names one of these guards where it's declared (src/routes/), and the router runs it
// before the handler: a visitor it turns away gets a redirect or an error page, and the handler never runs. A guard that
// lets someone through leaves who they are on the Ctx, as ctx.user and, for a player, ctx.character.

import type { Ctx } from '../http/context.js';
import { currentCampaign } from '../repo/campaigns.js';
import { characterOfLogin } from '../repo/characters.js';
import type { Character, User } from '../repo/types.js';
import { currentUser } from './session.js';

export type Guard = (ctx: Ctx) => Promise<void>;

/** The signed-in login, or off to the sign-in page. */
async function signIn(ctx: Ctx): Promise<User> {
  const user = await currentUser(ctx);
  if (!user) ctx.redirect('/login');
  ctx.user = user;
  return user;
}

/** Anyone, signed in or not: signing in, first-run setup. The handler sees no ctx.user. */
export const anyone: Guard = async () => {};

/** Any signed-in login: changing your own password. */
export const signedIn: Guard = async (ctx) => {
  await signIn(ctx);
};

/** The admin manages logins only; it runs no campaigns. */
export const adminOnly: Guard = async (ctx) => {
  const user = await signIn(ctx);
  if (user.role !== 'admin') {
    await ctx.abort(403, 'Only the admin can do that.');
  }
};

/** A DM, even one with no campaign yet: the pages for starting one, and for making the admin account. */
export const dmWithoutCampaign: Guard = async (ctx) => {
  const user = await signIn(ctx);
  if (user.role !== 'dm') {
    await ctx.abort(403, 'Only the DM can do that.');
  }
};

/**
 * A DM running a campaign. A DM's pages show their current campaign, so a DM with none yet is sent to Campaigns to start
 * one and pick its system.
 */
export const dmOnly: Guard = async (ctx) => {
  await dmWithoutCampaign(ctx);
  if (!(await currentCampaign(ctx))) {
    ctx.flash('Start a campaign first: give it a name and pick the system it plays.');
    ctx.redirect('/dm/campaigns');
  }
};

/** A player login, with or without a character: their campaigns, and asking to join another. Other logins go home. */
export const playerLogin: Guard = async (ctx) => {
  const user = await signIn(ctx);
  if (user.role !== 'player') ctx.redirect('/');
};

/**
 * A player playing a character, which becomes ctx.character: the one in the campaign they picked last. Other logins go
 * to their own home page, and a player with no character yet to their campaigns, to ask to join one.
 */
export const playerOnly: Guard = async (ctx) => {
  await playerLogin(ctx);
  const char = await playerCharacter(ctx, ctx.user);
  if (!char) {
    ctx.flash('You’re not in a campaign yet. Ask your DM for its join code, then ask to join here.');
    ctx.redirect('/campaigns');
  }
  ctx.character = char!;
};

/** The signed-in player's character in the campaign they're playing. */
export async function playerCharacter(ctx: Ctx, user: User): Promise<Character | null> {
  return ctx.remember('character', () => characterOfLogin(ctx, user.id));
}
