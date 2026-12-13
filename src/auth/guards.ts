// Who may use a route. Every route names one of these guards where it's declared (src/routes/), and the router runs it
// before the handler: a visitor it turns away gets a redirect or an error page, and the handler never runs. A guard that
// lets someone through leaves who they are on the Ctx, as ctx.user and, for a player, ctx.character.

import type { Ctx } from '../http/context.js';
import { currentCampaign } from '../repo/campaigns.js';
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

/** Admins and DMs: the logins that set their own passwords. */
export const staffOnly: Guard = async (ctx) => {
  const user = await signIn(ctx);
  if (user.role !== 'admin' && user.role !== 'dm') {
    await ctx.abort(403, 'Ask your DM to change your password.');
  }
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

/** A player whose login has a character, which becomes ctx.character. Other logins go to their own home page. */
export const playerOnly: Guard = async (ctx) => {
  const user = await signIn(ctx);
  if (user.role !== 'player') ctx.redirect('/');
  const char = await playerCharacter(ctx, user);
  if (!char) {
    await ctx.abort(403, 'Your login is not linked to a character yet. Ask your DM.');
  }
  ctx.character = char!;
};

/** The signed-in player's character. */
export async function playerCharacter(ctx: Ctx, user: User): Promise<Character | null> {
  const key = 'character:' + user.id;
  if (ctx.memo.has(key)) return ctx.memo.get(key) as Character | null;
  const char = await ctx.db.one<Character>('SELECT * FROM characters WHERE user_id = ?', [user.id]);
  ctx.memo.set(key, char);
  return char;
}
