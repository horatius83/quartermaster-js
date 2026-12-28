// The admin login manages every login: it adds DMs (and other admins), deletes logins, hands campaigns between DMs, and
// reads the account log. It runs no campaigns. Players are still added by their DM.

import { STAFF_PASSWORD_MIN, passwordMin } from '../auth/passwords.js';
import type { Ctx } from '../http/context.js';
import { DbError } from '../db/index.js';
import { UserError } from '../lib/errors.js';
import { byteLength } from '../lib/text.js';
import { campaignOwners, rulesetLabel } from '../repo/campaigns.js';
import {
  importSrd,
  isSrdSet,
  SRD_RULESETS,
  SRD_SETS,
  srdMisfiledItems,
  srdRefilePhrase,
  srdStaleCount,
  srdStatus,
  srdTakenKeys,
  type SrdSet,
} from '../repo/srd.js';
import { adminExists, anyAdmin, createLogin, deleteLoginIfFree, handCampaignTo, installCounts, loginById, loginList, setPassword, userLogPage, usernameTaken } from '../repo/users.js';
import {
  adminDashboardView,
  adminLogRows,
  adminLogView,
  adminUsersView,
  createFirstAdminView,
  type SrdSetStatus,
  type SrdSystem,
} from '../views/admin.js';

export const ADMIN_LOG_PAGE_SIZE = 50;

/** The admin's home: what's in the install at a glance, and loading each system's SRD items into its catalog. */
export async function adminDashboard(ctx: Ctx): Promise<void> {
  const srd: SrdSystem[] = [];
  for (const ruleset of SRD_RULESETS) {
    const taken = await srdTakenKeys(ctx, ruleset);
    const sets: SrdSetStatus[] = [];
    for (const set of Object.keys(SRD_SETS) as SrdSet[]) {
      const misfiled = await srdMisfiledItems(ctx, ruleset, set);
      sets.push({
        set,
        ...(await srdStatus(ctx, ruleset, set, taken)),
        stale: await srdStaleCount(ctx, ruleset, set),
        moved: misfiled.length,
        movedWhere: misfiled.length ? await srdRefilePhrase(ctx, misfiled) : '',
      });
    }
    srd.push({ ruleset, label: rulesetLabel(ruleset), sets });
  }
  await ctx.page(adminDashboardView(ctx, await installCounts(ctx), srd), 'Dashboard', 'dashboard');
}

/** Load one set of a system's SRD items (its gear or its magic items) into its catalog, which every DM's campaigns of that system share. */
export async function adminImportSrd(ctx: Ctx): Promise<void> {
  const ruleset = ctx.postStr('edition', 10);
  // A form from before magic items could be loaded sends no set, and meant the gear.
  const set = ctx.postStr('set', 10) || 'gear';
  if (!SRD_RULESETS.includes(ruleset)) {
    ctx.flash(`There are no SRD items to load for ${rulesetLabel(ruleset)}.`, 'error');
    ctx.redirect('/admin');
  }
  if (!isSrdSet(set)) {
    ctx.flash('There are no SRD items of that kind to load.', 'error');
    ctx.redirect('/admin');
  }
  const { added, skipped, tidied, moved, movedWhere } = await importSrd(ctx, ruleset, set);
  const noun = SRD_SETS[set].noun + (added === 1 ? '' : 's');
  const tidy = tidied ? ` ${tidied === 1 ? '1 description' : `${tidied} descriptions`} lost a sentence about a table the catalog doesn’t have.` : '';
  const refiled = moved ? ` ${moved === 1 ? '1 item' : `${moved} items`} moved ${movedWhere}.` : '';
  ctx.flash(`Added ${added} ${rulesetLabel(ruleset)} SRD ${noun}${skipped ? ` and skipped ${skipped} already in the catalog.` : '.'}${tidy}${refiled}`);
  ctx.redirect('/admin');
}

export async function adminUsers(ctx: Ctx): Promise<void> {
  const me = ctx.user;
  const view = adminUsersView(ctx, { users: await loginList(ctx), campaigns: await campaignOwners(ctx), me: me.id, old: ctx.takeOldInput() });
  await ctx.page(view, 'Users', 'users');
}

export async function adminUserCreate(ctx: Ctx): Promise<void> {
  const username = ctx.postStr('username', 50);
  const password = ctx.postedString('password');
  const role = ctx.postedString('role');

  // Never the password; a taken username is left out where it's the problem.
  const keep = ['username', 'role'];
  const taken = () => ctx.backWithError('/admin/users', `The username “${username}” is already taken.`, ['role']);

  if (role !== 'dm' && role !== 'admin') {
    ctx.backWithError('/admin/users', 'Choose whether the new login is a DM or an admin.', keep);
  }
  if (username === '' || byteLength(password) < STAFF_PASSWORD_MIN) {
    ctx.backWithError('/admin/users', `Pick a username and a password of at least ${STAFF_PASSWORD_MIN} characters.`, keep);
  }
  if (await usernameTaken(ctx, username)) {
    taken();
  }

  try {
    await ctx.transaction((ctx) => createLogin(ctx, username, password, role));
  } catch (e) {
    // Someone claimed the name between the check above and the insert.
    if (!(e instanceof DbError) || !(await usernameTaken(ctx, username))) throw e;
    taken();
  }

  ctx.flash(role === 'dm' ? `${username} can now sign in and start a campaign.` : `${username} is now an admin.`);
  ctx.redirect('/admin/users');
}

/**
 * Delete a login. A player's character stays in its campaign without a login. A DM goes only when their campaigns are
 * empty (no characters or stores), and the empty campaigns go with them, so deleting a DM can't wipe out a party; hand a
 * campaign to another DM first to keep it. The checks run with the DM's campaigns locked, so nothing can be added
 * meanwhile. The last admin always stays.
 */
export async function adminUserDelete(ctx: Ctx, id: number): Promise<void> {
  const me = ctx.user;
  if (id === me.id) {
    ctx.flash('You can’t delete the login you’re signed in with.', 'error');
    ctx.redirect('/admin/users');
  }
  const db = ctx.db;
  // Two admins deleting each other at once would each see the other's row still there; the lock makes the second wait,
  // and then see it's the last admin.
  const user = await ctx.orBack('/admin/users', () =>
    db.withLock('admins', () =>
      ctx.transaction((ctx) => deleteLoginIfFree(ctx, id)),
    ),
  );
  ctx.flash(`Deleted ${user.username}.`);
  ctx.redirect('/admin/users');
}

/**
 * Give a DM or a player who's forgotten their password a new one. It signs them out everywhere until they use it. A
 * player's DM can do this too, unless the player also plays in another DM's campaign; then it's up to the admin.
 */
export async function adminUserPassword(ctx: Ctx, id: number): Promise<void> {
  const login = await loginById(ctx, id);
  if (!login || login.role === 'admin') {
    await ctx.abort(404, 'No such DM or player.');
  }
  const password = ctx.postedString('password');
  const min = passwordMin(login!.role);
  if (byteLength(password) < min) {
    ctx.flash(`${login!.role === 'dm' ? 'DM' : 'Player'} passwords need at least ${min} characters.`, 'error');
    ctx.redirect('/admin/users');
  }
  await ctx.transaction((ctx) => setPassword(ctx, login!, password, 'Reset by the admin'));
  ctx.flash(`New password set for ${login!.username}. Let them know it.`);
  ctx.redirect('/admin/users');
}

/**
 * Hand a campaign, with its party, stores and history, to another DM. Fixes up an upgraded install, where every campaign
 * went to the oldest DM, and lets a DM be deleted without losing their party.
 */
export async function adminCampaignOwner(ctx: Ctx, campaignId: number): Promise<void> {
  const ownerId = ctx.postInt('owner_user_id');
  const moved = await ctx.orBack('/admin/users', () => ctx.transaction((ctx) => handCampaignTo(ctx, campaignId, ownerId)));
  ctx.flash(`${moved.dm} now runs ${moved.campaign}.`);
  ctx.redirect('/admin/users');
}

/** The account log, newest first, one page at a time; "Show older" asks for just the next rows. */
export async function adminLog(ctx: Ctx): Promise<void> {
  const found = await userLogPage(ctx, Math.max(0, ctx.getInt('before')), ADMIN_LOG_PAGE_SIZE + 1);
  const rows = found.slice(0, ADMIN_LOG_PAGE_SIZE);
  const hasMore = found.length > ADMIN_LOG_PAGE_SIZE;
  if (ctx.htmxTarget === 'log-more') {
    ctx.fragment(adminLogRows(ctx, rows, hasMore));
  }
  await ctx.page(adminLogView(ctx, rows, hasMore), 'Account log', 'log');
}

/**
 * Installs from before the admin login, and fresh ones (whose setup makes the first DM), have no admin. Until there is
 * one, a DM can make it here. After that this page is closed.
 */
export async function adminAccountForm(ctx: Ctx): Promise<void> {
  if (await adminExists(ctx)) {
    ctx.redirect('/dm');
  }
  await ctx.page(createFirstAdminView(ctx, ctx.takeOldInput()), 'Create the admin account', 'admin-account');
}

export async function adminAccountSubmit(ctx: Ctx): Promise<void> {
  const dm = ctx.user;
  const username = ctx.postStr('username', 50);
  const password = ctx.postedString('password');
  if (username === '' || byteLength(password) < STAFF_PASSWORD_MIN) {
    ctx.backWithError('/dm/admin-account', `Pick a username and a password of at least ${STAFF_PASSWORD_MIN} characters.`, ['username']);
  }
  if (await usernameTaken(ctx, username)) {
    ctx.backWithError('/dm/admin-account', `The username “${username}” is already taken.`, []);
  }
  const db = ctx.db;
  try {
    // The lock makes a second submit wait for the first, and then find the admin it made.
    await ctx.orBack('/dm', () =>
      db.withLock('admins', () =>
        ctx.transaction(async (ctx) => {
          if (await anyAdmin(ctx)) {
            throw new UserError('There is already an admin account.');
          }
          await createLogin(ctx, username, password, 'admin', `First admin, made by DM ${dm.username}`);
        }),
      ),
    );
  } catch (e) {
    if (!(e instanceof DbError) || !(await usernameTaken(ctx, username))) throw e;
    ctx.backWithError('/dm/admin-account', `The username “${username}” is already taken.`, []);
  }
  ctx.flash(`Admin account ${username} created. Sign out and sign in as ${username} to manage logins.`);
  ctx.redirect('/dm');
}
