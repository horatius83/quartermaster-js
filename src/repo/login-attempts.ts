import type { Ctx, TxCtx } from '../http/context.js';
import { now } from '../lib/text.js';

// Wrong passwords, by the name tried and the address it was tried from. What the limits are, and what happens at one, is
// checkPassword()'s business (src/auth/passwords.ts).

/** How many tries count against a name at one address, against that address in all, and against the name anywhere. */
export interface TryCounts {
  name: number;
  all: number;
  anywhere: number;
}

/** The tries made after `since`. Hold the 'sign-in' lock from here to addTry(), so no two tries see the same counts. */
export async function countTries({ db }: TxCtx, username: string, address: string, since: string): Promise<TryCounts> {
  const here = await db.one<{ address_tries: number; name_tries: number }>(
    `SELECT COUNT(*) AS address_tries, COALESCE(SUM(CASE WHEN username = ? THEN 1 ELSE 0 END), 0) AS name_tries
       FROM login_attempts WHERE ip = ? AND created_at > ?`,
    [username, address, since],
  );
  const anywhere = await db.val('SELECT COUNT(*) FROM login_attempts WHERE username = ? AND created_at > ?', [username, since]);
  return { name: Number(here?.name_tries ?? 0), all: Number(here?.address_tries ?? 0), anywhere: Number(anywhere) };
}

/** Count a try, and drop those from before `since`, which no longer count. */
export async function addTry({ db }: TxCtx, username: string, address: string, since: string): Promise<void> {
  await db.run('DELETE FROM login_attempts WHERE created_at < ?', [since]);
  await db.run('INSERT INTO login_attempts (username, ip, created_at) VALUES (?, ?, ?)', [username, address, now()]);
}

/** Forget a name's tries from one address, once its password was right there. */
export async function clearTries({ db }: Ctx, username: string, address: string): Promise<void> {
  await db.run('DELETE FROM login_attempts WHERE username = ? AND ip = ?', [username, address]);
}

/** How many addresses a name was tried from. */
export async function countAddressesTried({ db }: Ctx, username: string): Promise<number> {
  return Number(await db.val('SELECT COUNT(DISTINCT ip) FROM login_attempts WHERE username = ?', [username]));
}

/**
 * The names tried from an address: those of real logins, and only how many others there were, since one of those may be a
 * password typed into the username box by mistake.
 */
export async function namesTried({ db }: Ctx, address: string): Promise<{ logins: string[]; unknown: number }> {
  const rows = await db.all<{ username: string }>(
    'SELECT DISTINCT u.username FROM login_attempts a JOIN users u ON u.username = a.username WHERE a.ip = ? ORDER BY u.username',
    [address],
  );
  const names = Number(await db.val('SELECT COUNT(DISTINCT username) FROM login_attempts WHERE ip = ?', [address]));
  return { logins: rows.map((r) => r.username), unknown: names - rows.length };
}
