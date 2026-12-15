import type { Ctx } from '../http/context.js';
import type { User } from '../repo/types.js';

function regenerate(ctx: Ctx): Promise<void> {
  return new Promise((resolve, reject) => ctx.req.session.regenerate((err) => (err ? reject(err) : resolve())));
}

/** Empty the session but keep its id. */
export function clearSession(ctx: Ctx): void {
  const sess = ctx.req.session as unknown as Record<string, unknown>;
  for (const key of Object.keys(sess)) {
    if (key !== 'cookie') delete sess[key];
  }
}

/**
 * A session remembers the login's session_version from when it signed in. Bumping the version (setPassword does) ends
 * every session that has the old one. A session with no version at all signed in before versions existed, and is signed
 * out too, so it can't outlive a reset.
 */
export async function currentUser(ctx: Ctx): Promise<User | null> {
  if (ctx.memo.has('user')) return ctx.memo.get('user') as User | null;
  const id = ctx.session.user_id;
  let user = id ? await ctx.db.one<User>('SELECT id, username, role, session_version FROM users WHERE id = ?', [id]) : null;
  if (id && (!user || Number(user.session_version) !== ctx.session.session_version)) {
    // The login was deleted, or signed out by a new password. Drop everything it left, such as kept form input, so the
    // next login here can't see it.
    user = null;
    clearSession(ctx);
  }
  if (user) user = { ...user, id: Number(user.id), session_version: Number(user.session_version) };
  ctx.memo.set('user', user);
  return user;
}

/**
 * Sign in under a fresh session id, recording the login's current session_version. Also used after you change your own
 * password, so a copy of the old cookie is signed out along with every other session. Pass the session_version when you
 * have it, to save a query. What the session held (flash messages, say) carries over.
 */
export async function loginUser(ctx: Ctx, user: { id: number; session_version?: number }): Promise<void> {
  const version = user.session_version ?? Number(await ctx.db.val('SELECT session_version FROM users WHERE id = ?', [user.id]));
  const kept = { ...(ctx.req.session as unknown as Record<string, unknown>) };
  delete kept.cookie;
  await regenerate(ctx);
  Object.assign(ctx.req.session, kept);
  ctx.session.user_id = Number(user.id);
  ctx.session.session_version = version;
  ctx.memo.delete('user');
  ctx.memo.delete('campaign');
  ctx.memo.delete('character');
}

export async function logoutUser(ctx: Ctx): Promise<void> {
  clearSession(ctx);
  await regenerate(ctx);
  ctx.memo.set('user', null);
  ctx.memo.delete('campaign');
  ctx.memo.delete('character');
}
