import { STAFF_PASSWORD_MIN, checkPassword, passwordMin, hashPassword, needsRehash, wrongPasswordPauseMessage } from '../auth/passwords.js';
import { playerCharacter } from '../auth/guards.js';
import { currentUser, loginUser, logoutUser } from '../auth/session.js';
import type { Ctx } from '../http/context.js';
import { byteLength } from '../lib/text.js';
import { adoptOwnerlessCampaigns, createCampaign, postedCampaignRuleset, settleCampaignSystem, switchCampaign } from '../repo/campaigns.js';
import { createLogin, loginByName, loginWithHashById, needsSetup, rehashPassword, setPassword, usernameTaken } from '../repo/users.js';
import { loginView, passwordView, setupView } from '../views/auth.js';

export async function home(ctx: Ctx): Promise<void> {
  if (await needsSetup(ctx)) ctx.redirect('/setup');
  const user = await currentUser(ctx);
  if (!user) ctx.redirect('/login');
  if (user.role === 'player') {
    // A player with no character yet (or none left) starts on their campaigns, to ask to join one.
    ctx.redirect((await playerCharacter(ctx, user)) ? '/shop' : '/campaigns');
  }
  ctx.redirect(user.role === 'admin' ? '/admin' : '/dm');
}

export async function loginForm(ctx: Ctx): Promise<void> {
  if (await currentUser(ctx)) ctx.redirect('/');
  await ctx.page(loginView(ctx, { error: null, username: '' }), 'Sign in');
}

export async function loginSubmit(ctx: Ctx): Promise<void> {
  const username = ctx.postStr('username', 50);
  const password = ctx.postedString('password');
  const user = await loginByName(ctx, username);
  const result = await checkPassword(ctx, username, user, password, 'at sign-in');
  if (result !== 'ok' || !user) {
    const error = result === 'blocked' ? wrongPasswordPauseMessage() : 'That name and password don’t match our ledger.';
    return ctx.page(loginView(ctx, { error, username }), 'Sign in');
  }
  if (needsRehash(ctx, user.password_hash)) {
    await rehashPassword(ctx, Number(user.id), await hashPassword(ctx, password));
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
    const adopted = await adoptOwnerlessCampaigns(ctx, id, campaign);
    if (adopted) {
      await settleCampaignSystem(ctx, adopted, ruleset);
      return [id, Number(adopted.id)] as const;
    }
    return [id, await createCampaign(ctx, campaign, id, ruleset)] as const;
  });
  await loginUser(ctx, { id });
  switchCampaign(ctx, campaignId);
  ctx.flash('Welcome, Dungeon Master. Add your players to get started.');
  ctx.redirect('/dm/party');
}

// Everyone changes their own password here. The admin can also reset a DM's or a player's, and a DM a player's whose
// characters are all in that DM's campaigns.

export async function accountPasswordForm(ctx: Ctx): Promise<void> {
  await ctx.page(passwordView(ctx, passwordMin(ctx.user.role), ctx.user.role === 'player'), 'Change password', 'password');
}

export async function accountPasswordSubmit(ctx: Ctx): Promise<void> {
  const user = ctx.user;
  const current = ctx.postedString('current_password');
  const next = ctx.postedString('new_password');
  const confirm = ctx.postedString('confirm_password');

  // Guessing here counts against the same per-name limit as signing in (not the address-wide one: you're already signed
  // in). Once it's reached the session is signed out, so a stolen one can't be used to find the password: signing back
  // in needs the password itself.
  const row = await loginWithHashById(ctx, user.id);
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
  const min = passwordMin(user.role);
  if (byteLength(next) < min) {
    ctx.backWithError('/account/password', `Your new password needs at least ${min} characters.`, []);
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
