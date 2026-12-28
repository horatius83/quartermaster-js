import { hashPassword } from '../auth/passwords.js';
import { currentUser } from '../auth/session.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { clip, now } from '../lib/text.js';
import { UserError } from '../lib/errors.js';
import { campaignInUse } from './campaigns.js';
import { deleteOwnItems } from './items.js';
import type { Role, User, UserWithHash } from './types.js';

export type UserLogAction = 'create' | 'delete' | 'password' | 'lockout' | 'move';

/**
 * Record a change to a login in the account log, with who made it: `action` is 'create', 'delete', 'password' (a new
 * password; never the password itself), 'lockout' (too many wrong passwords for it, or with no `userId`, from one address
 * for any names), or 'move' (a campaign handed to the DM `userId`). Call inside the transaction that makes the change.
 * `actor` defaults to the signed-in user.
 */
export async function logUser(
  ctx: TxCtx,
  action: UserLogAction,
  userId: number | null,
  username: string,
  role: string,
  detail = '',
  actor?: { id: number; username: string } | null,
): Promise<void> {
  actor ??= await currentUser(ctx);
  await ctx.db.run(
    'INSERT INTO user_log (actor_user_id, actor_name, action, user_id, username, role, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [actor?.id ?? null, actor?.username ?? '', action, userId, username, role, clip(detail, 255), now()],
  );
}

/**
 * Create a login and log it. Every login is made through here, so none can skip the account log. With nobody signed in
 * (the first DM, at setup) the new login is logged as having made itself. Call inside a transaction. Throws a DbError
 * if the username is taken. Returns the new id.
 */
export async function createLogin(ctx: TxCtx, username: string, password: string, role: User['role'], detail = ''): Promise<number> {
  const { insertId } = await ctx.db.run('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)', [
    username,
    await hashPassword(ctx, password),
    role,
    now(),
  ]);
  await logUser(ctx, 'create', insertId, username, role, detail, (await currentUser(ctx)) ?? { id: insertId, username });
  return insertId;
}

/**
 * Give a login a new password and log it. Bumping session_version signs out every session of that login, so a reset
 * locks out whoever else was using it; to stay signed in after changing your own, call loginUser() with just your id
 * once this commits. Call inside a transaction.
 */
export async function setPassword(ctx: TxCtx, user: Pick<User, 'id' | 'username' | 'role'>, password: string, detail: string): Promise<void> {
  await ctx.db.run('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?', [
    await hashPassword(ctx, password),
    user.id,
  ]);
  await logUser(ctx, 'password', Number(user.id), user.username, user.role, detail);
}

/** Delete a login and log it. Call inside a transaction. */
export async function deleteLogin(ctx: TxCtx, user: Pick<User, 'id' | 'username' | 'role'>, detail = ''): Promise<void> {
  await ctx.db.run('DELETE FROM users WHERE id = ?', [user.id]);
  await logUser(ctx, 'delete', Number(user.id), user.username, user.role, detail);
}

/**
 * Delete player login `id` and log it with `detail`, unless it still plays a character somewhere or is waiting to hear
 * about joining a campaign. Returns whether it went. Call inside a transaction, once its character here is gone.
 */
export async function deletePlayerLoginIfUnused(ctx: TxCtx, id: number, detail: string): Promise<boolean> {
  const login = await loginById(ctx, id, { role: 'player', forUpdate: ctx.db.forUpdate });
  if (!login) return false;
  const inUse = await ctx.db.val(
    "SELECT 1 FROM characters WHERE user_id = ? UNION ALL SELECT 1 FROM join_requests WHERE user_id = ? AND status = 'pending' LIMIT 1",
    [id, id],
  );
  if (inUse) return false;
  await deleteLogin(ctx, login, detail);
  return true;
}

/** Whether the admin login exists yet. Once it does it always will (the last admin can't be deleted), so the session remembers. */
export async function adminExists(ctx: Ctx): Promise<boolean> {
  if (ctx.session.admin_exists) return true;
  return (ctx.session.admin_exists = Boolean(await ctx.db.val("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1")));
}

/** Whether any login already uses `username` (compared the way the unique key compares it). */
export async function usernameTaken(ctx: Ctx, username: string): Promise<boolean> {
  return Boolean(await ctx.db.val('SELECT id FROM users WHERE username = ?', [username]));
}

/** Whether `username` is a player's login: one who joins another campaign by asking with its join code. */
export async function isPlayerUsername(ctx: Ctx, username: string): Promise<boolean> {
  return Boolean(await ctx.db.val("SELECT 1 FROM users WHERE username = ? AND role = 'player'", [username]));
}

/**
 * Setup is open until someone can run the place: no admin and no DM yet. That's a fresh install, or an upgraded one left
 * with only player logins, whose campaigns then have no DM until setup makes one.
 */
export async function needsSetup(ctx: Ctx): Promise<boolean> {
  return !(await ctx.db.val("SELECT 1 FROM users WHERE role IN ('admin','dm') LIMIT 1"));
}

/** A login by id, or null: only one with `role` if given, and locked if given `forUpdate` (a transaction's ctx.db.forUpdate). */
export async function loginById(ctx: Ctx, id: number, { role, forUpdate = '' }: { role?: User['role']; forUpdate?: string } = {}): Promise<User | null> {
  const sql = 'SELECT id, username, role, session_version FROM users WHERE id = ?' + (role ? ' AND role = ?' : '') + forUpdate;
  return ctx.db.one<User>(sql, role ? [id, role] : [id]);
}

/** A login with its password hash, by name, for signing in. */
export function loginByName(ctx: Ctx, username: string): Promise<UserWithHash | null> {
  return ctx.db.one<UserWithHash>('SELECT * FROM users WHERE username = ?', [username]);
}

/** A login with its password hash, by id, for checking the password it was signed in with. */
export function loginWithHashById(ctx: Ctx, id: number): Promise<UserWithHash | null> {
  return ctx.db.one<UserWithHash>('SELECT id, username, role, password_hash FROM users WHERE id = ?', [id]);
}

/** Store a login's same password under a newer hash. Unlike setPassword, nobody is signed out and nothing is logged. */
export async function rehashPassword(ctx: Ctx, id: number, hash: string): Promise<void> {
  await ctx.db.run('UPDATE users SET password_hash = ? WHERE id = ?', [hash, id]);
}

export interface InstallCounts {
  dms: number;
  players: number;
  campaigns: number;
  items: number;
}

export interface UserRow {
  id: number;
  username: string;
  role: Role;
  created_at: string;
  /** A player's characters, one in each campaign they play in, by campaign name. */
  characters: { name: string; campaign_name: string; dm_name: string | null }[];
}

export interface UserLogRow {
  id: number;
  actor_name: string;
  action: string;
  username: string;
  role: string;
  detail: string;
  created_at: string;
}


/** How many DMs, players, campaigns and catalog items the install has, for the admin's dashboard. */
export async function installCounts(ctx: Ctx): Promise<InstallCounts> {
  return (await ctx.db.one<InstallCounts>(
    `SELECT (SELECT COUNT(*) FROM users WHERE role = 'dm') AS dms,
            (SELECT COUNT(*) FROM users WHERE role = 'player') AS players,
            (SELECT COUNT(*) FROM campaigns) AS campaigns,
            (SELECT COUNT(*) FROM items) AS items`,
  ))!;
}

/** Every login, admins then DMs then players, each player with the characters they play and where. */
export async function loginList(ctx: Ctx): Promise<UserRow[]> {
  const users = await ctx.db.all<Omit<UserRow, 'characters'>>(
    `SELECT id, username, role, created_at FROM users
      ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'dm' THEN 1 ELSE 2 END, username`,
  );
  const characters = await ctx.db.all<{ user_id: number; name: string; campaign_name: string; dm_name: string | null }>(
    `SELECT ch.user_id, ch.name, cp.name AS campaign_name, owner.username AS dm_name
       FROM characters ch
       JOIN campaigns cp ON cp.id = ch.campaign_id
       LEFT JOIN users owner ON owner.id = cp.owner_user_id
      WHERE ch.user_id IS NOT NULL
      ORDER BY cp.name, cp.id`,
  );
  const byUser = new Map<number, UserRow['characters']>();
  for (const { user_id, ...c } of characters) {
    byUser.set(Number(user_id), [...(byUser.get(Number(user_id)) ?? []), c]);
  }
  return users.map((u) => ({ ...u, characters: byUser.get(Number(u.id)) ?? [] }));
}

/** Up to `limit` account log entries, newest first, older than the entry `before` if given. */
export function userLogPage(ctx: Ctx, before: number, limit: number): Promise<UserLogRow[]> {
  return before > 0
    ? ctx.db.all<UserLogRow>(`SELECT * FROM user_log WHERE id < ? ORDER BY id DESC LIMIT ${limit}`, [before])
    : ctx.db.all<UserLogRow>(`SELECT * FROM user_log ORDER BY id DESC LIMIT ${limit}`);
}

/** Whether there's an admin login, asked of the database every time (unlike adminExists). */
export async function anyAdmin(ctx: Ctx): Promise<boolean> {
  return Boolean(await ctx.db.val("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1"));
}

/**
 * Delete a login, refusing (UserError) one that's gone, the last admin, or a DM who still runs a campaign with anything
 * in it; a DM's empty campaigns go with them, and a player's character stays without a login. Returns the login. Call
 * inside a transaction, holding the 'admins' lock.
 */
export async function deleteLoginIfFree(ctx: TxCtx, id: number): Promise<User> {
  const user = await loginById(ctx, id, { forUpdate: ctx.db.forUpdate });
  if (!user) {
    throw new UserError('That login is already gone.');
  }
  let detail = '';
  if (user.role === 'admin') {
    if (Number(await ctx.db.val("SELECT COUNT(*) FROM users WHERE role = 'admin'")) <= 1) {
      throw new UserError(`${user.username} is the last admin, so it stays.`);
    }
  } else if (user.role === 'dm') {
    const campaigns = await ctx.db.all<{ id: number; name: string }>('SELECT id, name FROM campaigns WHERE owner_user_id = ?' + ctx.db.forUpdate, [id]);
    for (const c of campaigns) {
      if (await campaignInUse(ctx, Number(c.id))) {
        throw new UserError(
          `${user.username} still runs ${c.name}. Hand it to another DM, or they need to remove its characters, stores, party stash and loot first.`,
        );
      }
    }
    await ctx.db.run('DELETE FROM campaigns WHERE owner_user_id = ?', [id]);
    for (const c of campaigns) {
      await deleteOwnItems(ctx, Number(c.id));
    }
    if (campaigns.length) {
      detail = 'Empty campaigns deleted too: ' + campaigns.map((c) => c.name).join(', ');
    }
  } else {
    const chars = await ctx.db.all<{ name: string; campaign_name: string }>(
      'SELECT ch.name, cp.name AS campaign_name FROM characters ch JOIN campaigns cp ON cp.id = ch.campaign_id WHERE ch.user_id = ? ORDER BY cp.name, cp.id',
      [id],
    );
    if (chars.length) {
      detail = chars.map((c) => `${c.name} stays in ${c.campaign_name}`).join(', ') + ' without a login';
    }
  }
  await deleteLogin(ctx, user, detail);
  return user;
}

/**
 * Hand a campaign, with its party, stores and history, to the DM `dmId`, logging it. Refuses (UserError) a campaign
 * gone, a login that's no DM, and the DM who runs it already. Returns their names. Call inside a transaction.
 */
export async function handCampaignTo(ctx: TxCtx, campaignId: number, dmId: number): Promise<{ campaign: string; dm: string }> {
  const campaign = await ctx.db.one<{ id: number; name: string; owner_user_id: number | null; old_owner: string | null }>(
    `SELECT c.id, c.name, c.owner_user_id, u.username AS old_owner
       FROM campaigns c LEFT JOIN users u ON u.id = c.owner_user_id
      WHERE c.id = ?` + ctx.db.forUpdate,
    [campaignId],
  );
  if (!campaign) throw new UserError('That campaign is gone.');
  const dm = await loginById(ctx, dmId, { role: 'dm', forUpdate: ctx.db.forUpdate });
  if (!dm) throw new UserError('Choose a DM to hand the campaign to.');
  if (Number(campaign.owner_user_id) === Number(dm.id)) {
    throw new UserError(`${dm.username} already runs ${campaign.name}.`);
  }
  await ctx.db.run('UPDATE campaigns SET owner_user_id = ? WHERE id = ?', [dm.id, campaignId]);
  await logUser(ctx, 'move', Number(dm.id), dm.username, 'dm', `${campaign.name}, from ${campaign.old_owner !== null ? `DM ${campaign.old_owner}` : 'no DM'}`);
  return { campaign: campaign.name, dm: dm.username };
}
