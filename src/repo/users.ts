import { hashPassword } from '../auth/passwords.js';
import { currentUser } from '../auth/session.js';
import type { Ctx } from '../http/context.js';
import { clip, now } from '../lib/text.js';
import type { User } from './types.js';

export type UserLogAction = 'create' | 'delete' | 'password' | 'lockout' | 'move';

/**
 * Record a change to a login in the account log, with who made it: `action` is 'create', 'delete', 'password' (a new
 * password; never the password itself), 'lockout' (too many wrong passwords for it, or with no `userId`, from one address
 * for any names), or 'move' (a campaign handed to the DM `userId`). Call inside the transaction that makes the change.
 * `actor` defaults to the signed-in user.
 */
export async function logUser(
  ctx: Ctx,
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
export async function createLogin(ctx: Ctx, username: string, password: string, role: User['role'], detail = ''): Promise<number> {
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
export async function setPassword(ctx: Ctx, user: Pick<User, 'id' | 'username' | 'role'>, password: string, detail: string): Promise<void> {
  await ctx.db.run('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?', [
    await hashPassword(ctx, password),
    user.id,
  ]);
  await logUser(ctx, 'password', Number(user.id), user.username, user.role, detail);
}

/** Delete a login and log it. Call inside a transaction. */
export async function deleteLogin(ctx: Ctx, user: Pick<User, 'id' | 'username' | 'role'>, detail = ''): Promise<void> {
  await ctx.db.run('DELETE FROM users WHERE id = ?', [user.id]);
  await logUser(ctx, 'delete', Number(user.id), user.username, user.role, detail);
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

/**
 * Setup is open until someone can run the place: no admin and no DM yet. That's a fresh install, or an upgraded one left
 * with only player logins, whose campaigns then have no DM until setup makes one.
 */
export async function needsSetup(ctx: Ctx): Promise<boolean> {
  return !(await ctx.db.val("SELECT 1 FROM users WHERE role IN ('admin','dm') LIMIT 1"));
}
