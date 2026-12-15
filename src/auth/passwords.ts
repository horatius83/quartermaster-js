import bcrypt from 'bcryptjs';
import type { Ctx } from '../http/context.js';
import { addressBlock, now } from '../lib/text.js';
import { logUser } from '../repo/users.js';
import type { UserWithHash } from '../repo/types.js';

/** Minimum password length for admins and DMs. */
export const STAFF_PASSWORD_MIN = 8;

/** Players' passwords, often first set by their DM, can be shorter than staff ones. */
export const PLAYER_PASSWORD_MIN = 6;

/** The shortest password a login with this role may have. */
export function passwordMin(role: string): number {
  return role === 'player' ? PLAYER_PASSWORD_MIN : STAFF_PASSWORD_MIN;
}

/** bcrypt's usual cost, and what existing hashes in the database were made with. */
const DEFAULT_COST = 10;

function cost(ctx: Ctx): number {
  return ctx.config.passwordCost ?? DEFAULT_COST;
}

/**
 * Hash a password with bcrypt. Written with the "$2y$" prefix (the same algorithm as "$2b$"), so the PHP app can
 * still check the hashes this app makes while both run against one database.
 */
export async function hashPassword(ctx: Ctx, password: string): Promise<string> {
  const hash = await bcrypt.hash(password, cost(ctx));
  return '$2y$' + hash.slice(4);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false; // not a bcrypt hash
  }
}

/** Whether a hash was made at another cost than the configured one, so it should be made again at sign-in. */
export function needsRehash(ctx: Ctx, hash: string): boolean {
  try {
    return bcrypt.getRounds(hash) !== cost(ctx);
  } catch {
    return true;
  }
}

// Wrong passwords, at sign-in or on the change-password form, slow guessing down. A name can be tried
// SIGN_IN_TRIES_PER_NAME times from one address, and an address can make SIGN_IN_TRIES_PER_ADDRESS wrong tries in all,
// per SIGN_IN_WINDOW. Counting a name per address means a stranger can't lock a DM out of signing in from home just by
// guessing their name somewhere else.
//
// "Address" here is addressBlock(): an IPv6 connection is handed a whole /64, so its addresses count as one. A guesser
// with many unrelated addresses still gets a few tries from each, so a name also has a limit across all of them,
// SIGN_IN_TRIES_PER_NAME_ANYWHERE. That one does pause the name for everybody, which is why it's set high: it takes a
// stranger ten addresses to reach it, and it holds them to that many guesses per window however many addresses they have.
export const SIGN_IN_WINDOW = 15 * 60;
export const SIGN_IN_TRIES_PER_NAME = 5;
export const SIGN_IN_TRIES_PER_ADDRESS = 20;
export const SIGN_IN_TRIES_PER_NAME_ANYWHERE = 50;

export function wrongPasswordPauseMessage(): string {
  return `Too many wrong passwords. Wait ${SIGN_IN_WINDOW / 60} minutes and try again.`;
}

export type PasswordCheck = 'ok' | 'wrong' | 'blocked';

/**
 * Check `password` for the login `user` (the row with password_hash, or null when no login has the name `username`),
 * counting wrong ones against the limits. 'blocked' means this address has to wait; it's checked first, so more tries
 * tell a guesser nothing. `addressLimit` false applies only the per-name limit at this address, for someone already
 * signed in: other people's mistakes, at a shared address or anywhere else, shouldn't pause them or sign them out.
 * `where` says where the password was typed, for the account log.
 */
export async function checkPassword(
  ctx: Ctx,
  username: string,
  user: Pick<UserWithHash, 'id' | 'username' | 'role' | 'password_hash'> | null,
  password: string,
  where: string,
  addressLimit = true,
): Promise<PasswordCheck> {
  const db = ctx.db;
  const address = addressBlock(ctx.clientAddress());
  const since = now(new Date(Date.now() - SIGN_IN_WINDOW * 1000));
  const tries = await db.one<{ address_tries: number; name_tries: number }>(
    `SELECT COUNT(*) AS address_tries, COALESCE(SUM(CASE WHEN username = ? THEN 1 ELSE 0 END), 0) AS name_tries
       FROM login_attempts WHERE ip = ? AND created_at > ?`,
    [username, address, since],
  );
  const nameTries = Number(tries?.name_tries ?? 0);
  const addressTries = Number(tries?.address_tries ?? 0);
  const anywhereTries = Number(await db.val('SELECT COUNT(*) FROM login_attempts WHERE username = ? AND created_at > ?', [username, since]));
  const blocked = (name: number, all: number, anywhere: number) =>
    name >= SIGN_IN_TRIES_PER_NAME || (addressLimit && (all >= SIGN_IN_TRIES_PER_ADDRESS || anywhere >= SIGN_IN_TRIES_PER_NAME_ANYWHERE));
  if (blocked(nameTries, addressTries, anywhereTries)) {
    return 'blocked';
  }

  if (user && (await verifyPassword(password, user.password_hash))) {
    await db.run('DELETE FROM login_attempts WHERE username = ? AND ip = ?', [username, address]);
    return 'ok';
  }
  if (!user) {
    // Spend as long as checking a real login's password does, so how fast the answer comes back doesn't tell a guesser
    // which names exist.
    await hashPassword(ctx, password);
  }

  await db.run('DELETE FROM login_attempts WHERE created_at < ?', [since]);
  await db.run('INSERT INTO login_attempts (username, ip, created_at) VALUES (?, ?, ?)', [username, address, now()]);
  // Each pause goes in the account log once, as it starts: a run of guesses is often the sign of a stolen session or a
  // leaked name, and guesses spread over many names show up as the address's pause.
  const minutes = SIGN_IN_WINDOW / 60;
  const from = `from ${address || 'an unknown address'}; paused for ${minutes} minutes`;
  if (nameTries + 1 === SIGN_IN_TRIES_PER_NAME && user) {
    await logUser(ctx, 'lockout', Number(user.id), user.username, user.role, `Too many wrong passwords ${where} ${from}`);
  }
  if (anywhereTries + 1 === SIGN_IN_TRIES_PER_NAME_ANYWHERE && user) {
    const addresses = Number(await db.val('SELECT COUNT(DISTINCT ip) FROM login_attempts WHERE username = ?', [username]));
    await logUser(
      ctx,
      'lockout',
      Number(user.id),
      user.username,
      user.role,
      `${SIGN_IN_TRIES_PER_NAME_ANYWHERE} wrong passwords from ${addresses} ${addresses === 1 ? 'address' : 'addresses'}; sign-in paused everywhere for ${minutes} minutes`,
    );
  }
  if (addressTries + 1 === SIGN_IN_TRIES_PER_ADDRESS) {
    // Only names that are real logins are written down. Anything else may be a password typed into the username box by
    // mistake, so it's only counted.
    const logins = (
      await db.all<{ username: string }>(
        'SELECT DISTINCT u.username FROM login_attempts a JOIN users u ON u.username = a.username WHERE a.ip = ? ORDER BY u.username',
        [address],
      )
    ).map((r) => r.username);
    const unknown = Number(await db.val('SELECT COUNT(DISTINCT username) FROM login_attempts WHERE ip = ?', [address])) - logins.length;
    let forWho = logins.length ? 'for: ' + logins.join(', ') : 'for no real login';
    if (unknown > 0) {
      forWho += (logins.length ? ', and ' : ', but ') + unknown + (unknown === 1 ? ' name with no login' : ' names with no login');
    }
    await logUser(ctx, 'lockout', null, '', '', `${SIGN_IN_TRIES_PER_ADDRESS} wrong passwords ${from}, ${forWho}`);
  }
  return blocked(nameTries + 1, addressTries + 1, anywhereTries + 1) ? 'blocked' : 'wrong';
}
