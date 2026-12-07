// The admin login manages every login: it adds DMs (and other admins), deletes logins, hands campaigns between DMs, and
// reads the account log. It runs no campaigns. Players are still added by their DM.

import { requireAdmin, requireDm } from '../auth/guards.js';
import { STAFF_PASSWORD_MIN } from '../auth/passwords.js';
import type { Ctx } from '../http/context.js';
import { DbError } from '../db/index.js';
import { UserError } from '../lib/errors.js';
import { byteLength } from '../lib/text.js';
import { rulesetLabel } from '../repo/campaigns.js';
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
import type { User } from '../repo/types.js';
import { adminExists, createLogin, deleteLogin, logUser, setPassword, usernameTaken } from '../repo/users.js';
import {
  adminDashboardView,
  adminLogRows,
  adminLogView,
  adminUsersView,
  createFirstAdminView,
  type CampaignOwnerRow,
  type InstallCounts,
  type SrdSetStatus,
  type SrdSystem,
  type UserLogRow,
  type UserRow,
} from '../views/admin.js';

export const ADMIN_LOG_PAGE_SIZE = 50;

/** Run `fn`, turning a UserError into an error flash and a trip to `back`. */
async function orBack<T>(ctx: Ctx, back: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UserError) {
      ctx.flash(e.message, 'error');
      ctx.redirect(back);
    }
    throw e;
  }
}

/** The admin's home: what's in the install at a glance, and loading each system's SRD items into its catalog. */
export async function adminDashboard(ctx: Ctx): Promise<void> {
  await requireAdmin(ctx);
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
  const counts = (await ctx.db.one<InstallCounts>(
    `SELECT (SELECT COUNT(*) FROM users WHERE role = 'dm') AS dms,
            (SELECT COUNT(*) FROM users WHERE role = 'player') AS players,
            (SELECT COUNT(*) FROM campaigns) AS campaigns,
            (SELECT COUNT(*) FROM items) AS items`,
  ))!;
  await ctx.page(adminDashboardView(ctx, counts, srd), 'Dashboard', 'dashboard');
}

/** Load one set of a system's SRD items (its gear or its magic items) into its catalog, which every DM's campaigns of that system share. */
export async function adminImportSrd(ctx: Ctx): Promise<void> {
  await requireAdmin(ctx);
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
  const me = await requireAdmin(ctx);
  const users = await ctx.db.all<UserRow>(
    `SELECT u.id, u.username, u.role, u.created_at,
            ch.name AS character_name, cp.name AS campaign_name, owner.username AS dm_name
       FROM users u
       LEFT JOIN characters ch ON ch.user_id = u.id
       LEFT JOIN campaigns cp ON cp.id = ch.campaign_id
       LEFT JOIN users owner ON owner.id = cp.owner_user_id
      ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'dm' THEN 1 ELSE 2 END, u.username`,
  );
  const campaigns = await ctx.db.all<CampaignOwnerRow>(
    `SELECT c.id, c.name, c.owner_user_id,
            (SELECT COUNT(*) FROM characters ch WHERE ch.campaign_id = c.id) AS character_count
       FROM campaigns c ORDER BY c.name, c.id`,
  );
  await ctx.page(adminUsersView(ctx, { users, campaigns, me: me.id, old: ctx.takeOldInput() }), 'Users', 'users');
}

export async function adminUserCreate(ctx: Ctx): Promise<void> {
  await requireAdmin(ctx);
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
    await ctx.db.transaction(() => createLogin(ctx, username, password, role));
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
  const me = await requireAdmin(ctx);
  if (id === me.id) {
    ctx.flash('You can’t delete the login you’re signed in with.', 'error');
    ctx.redirect('/admin/users');
  }
  const db = ctx.db;
  // Two admins deleting each other at once would each see the other's row still there; the lock makes the second wait,
  // and then see it's the last admin.
  const user = await orBack(ctx, '/admin/users', () =>
    db.withLock('admins', () =>
      db.transaction(async () => {
        const user = await db.one<User>('SELECT id, username, role FROM users WHERE id = ?' + db.forUpdate, [id]);
        if (!user) {
          throw new UserError('That login is already gone.');
        }
        let detail = '';
        if (user.role === 'admin') {
          if (Number(await db.val("SELECT COUNT(*) FROM users WHERE role = 'admin'")) <= 1) {
            throw new UserError(`${user.username} is the last admin, so it stays.`);
          }
        } else if (user.role === 'dm') {
          const campaigns = await db.all<{ id: number; name: string }>('SELECT id, name FROM campaigns WHERE owner_user_id = ?' + db.forUpdate, [id]);
          for (const c of campaigns) {
            const inUse = await db.val(
              `SELECT 1 FROM characters WHERE campaign_id = ? UNION ALL SELECT 1 FROM stores WHERE campaign_id = ?
               UNION ALL SELECT 1 FROM party_items WHERE campaign_id = ?
         UNION ALL SELECT 1 FROM loot_box WHERE campaign_id = ? UNION ALL SELECT 1 FROM loot WHERE campaign_id = ? AND status <> 'done' LIMIT 1`,
              [c.id, c.id, c.id, c.id, c.id],
            );
            if (inUse) {
              throw new UserError(
                `${user.username} still runs ${c.name}. Hand it to another DM, or they need to remove its characters, stores, party stash and loot first.`,
              );
            }
          }
          await db.run('DELETE FROM campaigns WHERE owner_user_id = ?', [id]);
          if (campaigns.length) {
            detail = 'Empty campaigns deleted too: ' + campaigns.map((c) => c.name).join(', ');
          }
        } else {
          const char = await db.one<{ name: string; campaign_name: string }>(
            'SELECT ch.name, cp.name AS campaign_name FROM characters ch JOIN campaigns cp ON cp.id = ch.campaign_id WHERE ch.user_id = ?',
            [id],
          );
          if (char) {
            detail = `${char.name} stays in ${char.campaign_name} without a login`;
          }
        }
        await deleteLogin(ctx, user, detail);
        return user;
      }),
    ),
  );
  ctx.flash(`Deleted ${user.username}.`);
  ctx.redirect('/admin/users');
}

/** Give a DM who's forgotten their password a new one. It signs them out everywhere until they use it. */
export async function adminUserPassword(ctx: Ctx, id: number): Promise<void> {
  await requireAdmin(ctx);
  const dm = (await ctx.db.one<User>("SELECT id, username, role FROM users WHERE id = ? AND role = 'dm'", [id])) ?? (await ctx.abort(404, 'No such DM.'));
  const password = ctx.postedString('password');
  if (byteLength(password) < STAFF_PASSWORD_MIN) {
    ctx.flash(`DM passwords need at least ${STAFF_PASSWORD_MIN} characters.`, 'error');
    ctx.redirect('/admin/users');
  }
  await ctx.db.transaction(() => setPassword(ctx, dm, password, 'Reset by the admin'));
  ctx.flash(`New password set for ${dm.username}. Let them know it.`);
  ctx.redirect('/admin/users');
}

/**
 * Hand a campaign, with its party, stores and history, to another DM. Fixes up an upgraded install, where every campaign
 * went to the oldest DM, and lets a DM be deleted without losing their party.
 */
export async function adminCampaignOwner(ctx: Ctx, campaignId: number): Promise<void> {
  await requireAdmin(ctx);
  const ownerId = ctx.postInt('owner_user_id');
  const db = ctx.db;
  const moved = await orBack(ctx, '/admin/users', () =>
    db.transaction(async () => {
      const campaign = await db.one<{ id: number; name: string; owner_user_id: number | null; old_owner: string | null }>(
        `SELECT c.id, c.name, c.owner_user_id, u.username AS old_owner
           FROM campaigns c LEFT JOIN users u ON u.id = c.owner_user_id
          WHERE c.id = ?` + db.forUpdate,
        [campaignId],
      );
      if (!campaign) throw new UserError('That campaign is gone.');
      const dm = await db.one<{ id: number; username: string }>("SELECT id, username FROM users WHERE id = ? AND role = 'dm'" + db.forUpdate, [ownerId]);
      if (!dm) throw new UserError('Choose a DM to hand the campaign to.');
      if (Number(campaign.owner_user_id) === Number(dm.id)) {
        throw new UserError(`${dm.username} already runs ${campaign.name}.`);
      }
      await db.run('UPDATE campaigns SET owner_user_id = ? WHERE id = ?', [dm.id, campaignId]);
      await logUser(ctx, 'move', Number(dm.id), dm.username, 'dm', `${campaign.name}, from ${campaign.old_owner !== null ? `DM ${campaign.old_owner}` : 'no DM'}`);
      return { campaign: campaign.name, dm: dm.username };
    }),
  );
  ctx.flash(`${moved.dm} now runs ${moved.campaign}.`);
  ctx.redirect('/admin/users');
}

/** The account log, newest first, one page at a time; "Show older" asks for just the next rows. */
export async function adminLog(ctx: Ctx): Promise<void> {
  await requireAdmin(ctx);
  let sql = 'SELECT * FROM user_log';
  const params: number[] = [];
  const before = Math.max(0, ctx.getInt('before'));
  if (before > 0) {
    sql += ' WHERE id < ?';
    params.push(before);
  }
  const found = await ctx.db.all<UserLogRow>(`${sql} ORDER BY id DESC LIMIT ${ADMIN_LOG_PAGE_SIZE + 1}`, params);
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
  await requireDm(ctx, false);
  if (await adminExists(ctx)) {
    ctx.redirect('/dm');
  }
  await ctx.page(createFirstAdminView(ctx, ctx.takeOldInput()), 'Create the admin account', 'admin-account');
}

export async function adminAccountSubmit(ctx: Ctx): Promise<void> {
  const dm = await requireDm(ctx, false);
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
    await orBack(ctx, '/dm', () =>
      db.withLock('admins', () =>
        db.transaction(async () => {
          if (await db.val("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1")) {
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
