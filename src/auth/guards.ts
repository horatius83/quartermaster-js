import type { Ctx } from '../http/context.js';
import { currentCampaign } from '../repo/campaigns.js';
import type { Character, User } from '../repo/types.js';
import { currentUser } from './session.js';

export async function requireLogin(ctx: Ctx): Promise<User> {
  const user = await currentUser(ctx);
  if (!user) ctx.redirect('/login');
  return user;
}

/**
 * A DM's pages show their current campaign, so a DM with none yet is sent to Campaigns to start one and pick its system.
 * The pages that work without one pass needsCampaign false.
 */
export async function requireDm(ctx: Ctx, needsCampaign = true): Promise<User> {
  const user = await requireLogin(ctx);
  if (user.role !== 'dm') {
    await ctx.abort(403, 'Only the DM can do that.');
  }
  if (needsCampaign && !(await currentCampaign(ctx))) {
    ctx.flash('Start a campaign first: give it a name and pick the system it plays.');
    ctx.redirect('/dm/campaigns');
  }
  return user;
}

/** The admin manages logins only; it runs no campaigns. */
export async function requireAdmin(ctx: Ctx): Promise<User> {
  const user = await requireLogin(ctx);
  if (user.role !== 'admin') {
    await ctx.abort(403, 'Only the admin can do that.');
  }
  return user;
}

/** Admins and DMs: the logins that set their own passwords. */
export async function requireStaff(ctx: Ctx): Promise<User> {
  const user = await requireLogin(ctx);
  if (user.role !== 'admin' && user.role !== 'dm') {
    await ctx.abort(403, 'Ask your DM to change your password.');
  }
  return user;
}

/** The signed-in player's character. */
export async function playerCharacter(ctx: Ctx, user: User): Promise<Character | null> {
  const key = 'character:' + user.id;
  if (ctx.memo.has(key)) return ctx.memo.get(key) as Character | null;
  const char = await ctx.db.one<Character>('SELECT * FROM characters WHERE user_id = ?', [user.id]);
  ctx.memo.set(key, char);
  return char;
}

/** Returns the logged-in player's character. */
export async function requirePlayer(ctx: Ctx): Promise<Character> {
  const user = await requireLogin(ctx);
  if (user.role !== 'player') ctx.redirect('/');
  const char = await playerCharacter(ctx, user);
  if (!char) {
    return ctx.abort(403, 'Your login is not linked to a character yet. Ask your DM.');
  }
  return char;
}
