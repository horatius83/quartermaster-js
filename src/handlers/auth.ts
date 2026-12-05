import { requireLogin, requireStaff } from '../auth/guards.js';
import { STAFF_PASSWORD_MIN, checkPassword, hashPassword, needsRehash, wrongPasswordPauseMessage } from '../auth/passwords.js';
import { currentUser, loginUser, logoutUser } from '../auth/session.js';
import type { Ctx } from '../http/context.js';
import { byteLength } from '../lib/text.js';
import { createCampaign, postedCampaignRuleset, settleCampaignSystem, switchCampaign } from '../repo/campaigns.js';
import type { Campaign, UserWithHash } from '../repo/types.js';
import { createLogin, needsSetup, setPassword, usernameTaken } from '../repo/users.js';
import { loginView, passwordView, setupView } from '../views/auth.js';

export async function home(ctx: Ctx): Promise<void> {
  if (await needsSetup(ctx)) ctx.redirect('/setup');
  const user = await requireLogin(ctx);
  ctx.redirect(user.role === 'admin' ? '/admin' : user.role === 'dm' ? '/dm' : '/shop');
}

export async function loginForm(ctx: Ctx): Promise<void> {
  if (await currentUser(ctx)) ctx.redirect('/');
  await ctx.page(loginView(ctx, { error: null, username: '' }), 'Sign in');
}

export async function loginSubmit(ctx: Ctx): Promise<void> {
  const username = ctx.postStr('username', 50);
  const password = ctx.postedString('password');
  const user = await ctx.db.one<UserWithHash>('SELECT * FROM users WHERE username = ?', [username]);
  const result = await checkPassword(ctx, username, user, password, 'at sign-in');
  if (result !== 'ok' || !user) {
    const error = result === 'blocked' ? wrongPasswordPauseMessage() : 'That name and password don’t match our ledger.';
    return ctx.page(loginView(ctx, { error, username }), 'Sign in');
  }
  if (needsRehash(ctx, user.password_hash)) {
    await ctx.db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(ctx, password), user.id]);
  }
  await loginUser(ctx, { id: Number(user.id), session_version: Number(user.session_version) });
  ctx.redirect('/');
}

export async function logoutSubmit(ctx: Ctx): Promise<void> {
  await logoutUser(ctx);
  ctx.redirect('/login');
}

export async function setupForm(ctx: Ctx): Promise<void> {
  if (!(await needsSetup(ctx))) ctx.redirect('/login');
  // Errors stay on the card rather than fading as toasts, so they can't be missed.
  const old = ctx.takeOldInput();
  await ctx.page(setupView(ctx, { errors: ctx.takeFlashes('error'), old }), 'Set up Quartermaster');
}

export async function setupSubmit(ctx: Ctx): Promise<void> {
  if (!(await needsSetup(ctx))) ctx.redirect('/login');
  const username = ctx.postStr('username', 50);
  const password = ctx.postedString('password');
  const campaign = ctx.postStr('campaign', 100);
  if (username === '' || byteLength(password) < STAFF_PASSWORD_MIN || campaign === '') {
    ctx.backWithError(
      '/setup',
      `Pick a username, a password of at least ${STAFF_PASSWORD_MIN} characters and a campaign name.`,
      ['username', 'campaign', 'ruleset'],
    );
  }
  if (await usernameTaken(ctx, username)) {
    ctx.backWithError('/setup', `The username “${username}” is already taken.`, ['campaign', 'ruleset']);
  }
  const ruleset = postedCampaignRuleset(ctx);
  const [id, campaignId] = await ctx.db.transaction(async () => {
    const id = await createLogin(ctx, username, password, 'dm', 'First DM, at setup');
    // An upgraded database already has campaigns with no DM: the new DM runs them all, and names the first.
    let campaignId = Number(await ctx.db.val('SELECT id FROM campaigns WHERE owner_user_id IS NULL ORDER BY id LIMIT 1'));
    if (campaignId) {
      await ctx.db.run('UPDATE campaigns SET owner_user_id = ? WHERE owner_user_id IS NULL', [id]);
      await ctx.db.run('UPDATE campaigns SET name = ? WHERE id = ?', [campaign, campaignId]);
      const row = (await ctx.db.one<Campaign>('SELECT * FROM campaigns WHERE id = ?', [campaignId]))!;
      await settleCampaignSystem(ctx, row, ruleset);
    } else {
      campaignId = await createCampaign(ctx, campaign, id, ruleset);
    }
    return [id, campaignId] as const;
  });
  await loginUser(ctx, { id });
  switchCampaign(ctx, campaignId);
  ctx.flash('Welcome, Dungeon Master. Add your players to get started.');
  ctx.redirect('/dm/party');
}

// Admins and DMs change their own password here. Players' passwords are set by their DM, and DMs' can also be reset by
// the admin.

export async function accountPasswordForm(ctx: Ctx): Promise<void> {
  await requireStaff(ctx);
  await ctx.page(passwordView(ctx), 'Change password', 'password');
}

export async function accountPasswordSubmit(ctx: Ctx): Promise<void> {
  const user = await requireStaff(ctx);
  const current = ctx.postedString('current_password');
  const next = ctx.postedString('new_password');
  const confirm = ctx.postedString('confirm_password');

  // Guessing here counts against the same per-name limit as signing in (not the address-wide one: you're already signed
  // in). Once it's reached the session is signed out, so a stolen one can't be used to find the password: signing back
  // in needs the password itself.
  const row = await ctx.db.one<UserWithHash>('SELECT id, username, role, password_hash FROM users WHERE id = ?', [user.id]);
  const result = await checkPassword(ctx, user.username, row, current, 'on the change-password form', false);
  if (result === 'blocked') {
    await logoutUser(ctx);
    ctx.flash(wrongPasswordPauseMessage() + ' You’ve been signed out.', 'error');
    ctx.redirect('/login');
  }
  // Nothing is kept on failure: every field here is a password.
  if (result === 'wrong') {
    ctx.backWithError('/account/password', 'Your current password isn’t right.', []);
  }
  if (byteLength(next) < STAFF_PASSWORD_MIN) {
    ctx.backWithError('/account/password', `Your new password needs at least ${STAFF_PASSWORD_MIN} characters.`, []);
  }
  if (next !== confirm) {
    ctx.backWithError('/account/password', 'The two new passwords don’t match.', []);
  }
  await ctx.db.transaction(() => setPassword(ctx, user, next, 'Changed their own password'));
  // A fresh session id under the new session_version keeps you, and only you, signed in.
  await loginUser(ctx, { id: user.id });
  ctx.flash('Password changed. You’re still signed in here; anywhere else will need the new one.');
  ctx.redirect('/');
}
