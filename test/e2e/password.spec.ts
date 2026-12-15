import type { Page } from '@playwright/test';
import { test, expect, signIn, signInAsDm, toasts, ADMIN, DM, PLAYER_PASSWORD, type OpenPage } from './fixtures.js';
import { checkSession } from './harness/harness.js';

const signInAsAdmin = (page: Page) => signIn(page, ADMIN.username, ADMIN.password);

async function changeOwnPassword(page: Page, current: string, next: string, again = next) {
  await page.goto('/account/password');
  await page.getByLabel('Current password').fill(current);
  await page.getByLabel(/^New password \(/).fill(next);
  await page.getByLabel('New password again').fill(again);
  await page.getByRole('button', { name: 'Change password' }).click();
}

async function expectSignInFails(page: Page, username: string, password: string) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Open the ledger' }).click();
  await expect(page.getByRole('alert')).toContainText('don’t match');
}

test('a DM changes their own password, and other sessions end', async ({ page, openPage }) => {
  // The same DM, signed in somewhere else.
  const elsewhere = await openPage();
  await signInAsDm(elsewhere);

  await signInAsDm(page);
  await page.getByRole('link', { name: 'Change password' }).click();
  await changeOwnPassword(page, 'not-it', 'dragon-hoard');
  await expect(toasts(page)).toContainText('Your current password isn’t right.');
  await changeOwnPassword(page, DM.password, 'dragon-hoard', 'dragon-hord');
  await expect(toasts(page)).toContainText('The two new passwords don’t match.');

  await changeOwnPassword(page, DM.password, 'dragon-hoard');
  await expect(toasts(page)).toContainText('Password changed.');
  // Still signed in here...
  await page.goto('/dm/party');
  await expect(page).toHaveURL(/\/dm\/party$/);
  // ...but not elsewhere.
  await elsewhere.goto('/dm');
  await expect(elsewhere).toHaveURL(/\/login$/);

  await expectSignInFails(page, DM.username, DM.password);
  await signIn(page, DM.username, 'dragon-hoard');
  await expect(page).toHaveURL(/\/dm$/);

  await signInAsAdmin(page);
  await page.goto('/admin/log');
  const first = page.locator('table.ledger tbody tr').first();
  await expect(first).toContainText('New password for DM dm');
  await expect(first).toContainText('Changed their own password');
  await expect(page.locator('table.ledger')).not.toContainText('dragon-hoard');
});

test('a copy of the session cookie stops working once its owner changes the password', async ({ page, openPage }) => {
  await signInAsDm(page);
  const thiefPage = await openPage();
  await thiefPage.context().addCookies(await page.context().cookies());
  await thiefPage.goto('/dm');
  await expect(thiefPage).toHaveURL(/\/dm$/);

  await changeOwnPassword(page, DM.password, 'dragon-hoard');
  await expect(toasts(page)).toContainText('Password changed.');
  await page.goto('/dm');
  await expect(page).toHaveURL(/\/dm$/);
  await thiefPage.goto('/dm');
  await expect(thiefPage).toHaveURL(/\/login$/);
});

test('a session from before session versions, or of a deleted login, is signed out and emptied', async () => {
  // The fixture has already reseeded the database.
  expect(await checkSession('legacy')).toEqual({ user: null, sessionKeys: [] });
  expect(await checkSession('deleted')).toEqual({ user: null, sessionKeys: [] });
  const current = await checkSession('current');
  expect(current.user).toBe('dm');
  expect(current.sessionKeys).toEqual(expect.arrayContaining(['user_id', 'old_input', 'session_version']));
});

async function tryToSignIn(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Open the ledger' }).click();
}

test('too many wrong passwords at sign-in pause that name, and it is logged', async ({ page }) => {
  for (let i = 1; i < 5; i++) {
    await tryToSignIn(page, DM.username, `wrong-${i}`);
    await expect(page.getByRole('alert')).toContainText('don’t match');
  }
  await tryToSignIn(page, DM.username, 'wrong-5');
  await expect(page.getByRole('alert')).toContainText('Too many wrong passwords');
  // Even the right password waits now.
  await tryToSignIn(page, DM.username, DM.password);
  await expect(page.getByRole('alert')).toContainText('Too many wrong passwords');

  // Other names from the same address still work, and the admin sees what happened.
  await signInAsAdmin(page);
  await page.goto('/admin/log');
  const first = page.locator('table.ledger tbody tr').first();
  await expect(first).toContainText('Too many wrong passwords for DM dm');
  await expect(first).toContainText('at sign-in');
});

/** A page whose requests look like they come from $address (the test servers trust X-Test-Client-IP: harness/env.ts). */
function pageFrom(openPage: OpenPage, address: string): Promise<Page> {
  return openPage({ extraHTTPHeaders: { 'X-Test-Client-IP': address } });
}

test('a name paused from one address can still sign in from another', async ({ openPage }) => {
  const stranger = await pageFrom(openPage, '203.0.113.5');
  for (let i = 1; i <= 5; i++) {
    await tryToSignIn(stranger, DM.username, `wrong-${i}`);
  }
  await expect(stranger.getByRole('alert')).toContainText('Too many wrong passwords');

  const home = await pageFrom(openPage, '203.0.113.6');
  await signInAsDm(home);
  await expect(home).toHaveURL(/\/dm$/);
});

test('IPv6 addresses in one /64 count as one address', async ({ openPage }) => {
  // One connection can use any address in its /64, so a new one mustn't buy five more guesses.
  for (let i = 1; i <= 5; i++) {
    const guesser = await pageFrom(openPage, `2001:db8:1:2::${i}`);
    await tryToSignIn(guesser, DM.username, `wrong-${i}`);
  }
  const sameBlock = await pageFrom(openPage, '2001:db8:1:2:aaaa:bbbb:cccc:dddd');
  await tryToSignIn(sameBlock, DM.username, DM.password);
  await expect(sameBlock.getByRole('alert')).toContainText('Too many wrong passwords');

  const nextBlock = await pageFrom(openPage, '2001:db8:1:3::1');
  await signInAsDm(nextBlock);
  await expect(nextBlock).toHaveURL(/\/dm$/);
  // The account log names the /64 that's paused.
  const admin = await pageFrom(openPage, '203.0.113.20');
  await signInAsAdmin(admin);
  await admin.goto('/admin/log');
  await expect(admin.locator('table.ledger tbody tr').first()).toContainText('from 2001:db8:1:2::/64');
});

test('guesses for one name from many addresses pause the name everywhere, but not a session', async ({ openPage }) => {
  test.slow(); // fifty sign-in tries
  const dm = await pageFrom(openPage, '203.0.113.30');
  await signInAsDm(dm);

  // Four tries from each address stay under its own limit; the 50th try reaches the name's.
  // One browser stands in for all the addresses: opening a new one for each is slow.
  const guesser = await openPage();
  let tries = 0;
  for (let host = 100; tries < 50; host++) {
    await guesser.setExtraHTTPHeaders({ 'X-Test-Client-IP': `198.51.100.${host}` });
    for (let i = 1; i <= 4 && tries < 50; i++, tries++) {
      await tryToSignIn(guesser, DM.username, `wrong-${host}-${i}`);
    }
  }

  // An address that has never guessed waits too, even with the right password.
  const home = await pageFrom(openPage, '203.0.113.31');
  await tryToSignIn(home, DM.username, DM.password);
  await expect(home.getByRole('alert')).toContainText('Too many wrong passwords');
  // Other names aren't paused, and the DM's own session carries on.
  await signInAsAdmin(home);
  await home.goto('/admin/log');
  const first = home.locator('table.ledger tbody tr').first();
  await expect(first).toContainText('50 wrong passwords from 13 addresses');
  await expect(first).toContainText('sign-in paused everywhere');

  await changeOwnPassword(dm, DM.password, 'dragon-hoard');
  await expect(toasts(dm)).toContainText('Password changed.');
});

test('guesses spread over many names pause the address, and it is logged', async ({ openPage }) => {
  const sprayer = await pageFrom(openPage, '203.0.113.7');
  // One "name" is a password typed into the wrong box, which must never be written down.
  const names = ['dm', 'admin', 'Sunken-Crown-77', 'bryn', 'tamsin'];
  for (let round = 1; round <= 4; round++) {
    for (const name of names) {
      await tryToSignIn(sprayer, name, `wrong-${round}`);
    }
  }
  await expect(sprayer.getByRole('alert')).toContainText('Too many wrong passwords');
  // No single name reached its limit, but the address waits, even for a right password.
  await tryToSignIn(sprayer, 'oskar', 'adventure');
  await expect(sprayer.getByRole('alert')).toContainText('Too many wrong passwords');

  const admin = await pageFrom(openPage, '203.0.113.8');
  await signInAsAdmin(admin);
  await admin.goto('/admin/log');
  const first = admin.locator('table.ledger tbody tr').first();
  await expect(first).toContainText('Too many wrong passwords from one address');
  await expect(first).toContainText('from 203.0.113.7');
  await expect(first).toContainText('for: admin, bryn, dm, tamsin, and 1 name with no login');
  await expect(admin.locator('table.ledger')).not.toContainText('Sunken-Crown-77');
});

test('other people’s wrong passwords at a shared address don’t sign a DM out', async ({ openPage }) => {
  const dm = await pageFrom(openPage, '203.0.113.9');
  await signInAsDm(dm);
  const players = await pageFrom(openPage, '203.0.113.9');
  for (let i = 1; i <= 20; i++) {
    await tryToSignIn(players, `player-${i % 4}`, 'typo');
  }
  await expect(players.getByRole('alert')).toContainText('Too many wrong passwords');

  await changeOwnPassword(dm, DM.password, 'dragon-hoard');
  await expect(toasts(dm)).toContainText('Password changed.');
});

test('too many wrong current passwords sign the session out', async ({ page }) => {
  await signInAsDm(page);
  for (let i = 1; i < 5; i++) {
    await changeOwnPassword(page, `wrong-${i}`, 'dragon-hoard');
    await expect(toasts(page)).toContainText('Your current password isn’t right.');
  }
  await changeOwnPassword(page, 'wrong-5', 'dragon-hoard');
  await expect(page).toHaveURL(/\/login$/);
  await expect(toasts(page)).toContainText('Too many wrong passwords');
  await page.goto('/dm');
  await expect(page).toHaveURL(/\/login$/);
  // Signing straight back in to keep guessing is paused too.
  await tryToSignIn(page, DM.username, DM.password);
  await expect(page.getByRole('alert')).toContainText('Too many wrong passwords');

  await signInAsAdmin(page);
  await page.goto('/admin/log');
  await expect(page.locator('table.ledger tbody tr').first()).toContainText('on the change-password form');
});

test('the admin changes their own password', async ({ page }) => {
  await signInAsAdmin(page);
  await changeOwnPassword(page, ADMIN.password, 'keeper-of-keys');
  await expect(toasts(page)).toContainText('Password changed.');
  await expectSignInFails(page, ADMIN.username, ADMIN.password);
  await signIn(page, ADMIN.username, 'keeper-of-keys');
  await expect(page).toHaveURL(/\/admin$/);
});

test('the admin resets a DM’s password, which signs the DM out', async ({ page, openPage }) => {
  const dmPage = await openPage();
  await signInAsDm(dmPage);

  await signInAsAdmin(page);
  await page.goto('/admin/users');
  await page.getByLabel('New password for dm').fill('fresh-start');
  await page.locator('form', { has: page.getByLabel('New password for dm') }).getByRole('button', { name: 'Reset password' }).click();
  await expect(toasts(page)).toContainText('New password set for dm.');
  await page.goto('/admin/log');
  const first = page.locator('table.ledger tbody tr').first();
  await expect(first).toContainText('New password for DM dm');
  await expect(first).toContainText('Reset by the admin');

  await dmPage.goto('/dm');
  await expect(dmPage).toHaveURL(/\/login$/);
  await expectSignInFails(dmPage, DM.username, DM.password);
  await signIn(dmPage, DM.username, 'fresh-start');
  await expect(dmPage).toHaveURL(/\/dm$/);
});

test('DMs and players have a reset form, admins don’t, and only the admin can use it', async ({ page }) => {
  await signInAsAdmin(page);
  await page.goto('/admin/users');
  await expect(page.getByLabel('New password for dm')).toBeVisible();
  // A player may play for several DMs, so the admin can reset theirs too.
  await expect(page.getByLabel('New password for bryn')).toBeVisible();
  await expect(page.getByLabel('New password for admin')).toHaveCount(0);

  await signInAsDm(page);
  const text = await page.evaluate(async () => {
    const csrf = (document.querySelector('input[name=_csrf]') as HTMLInputElement).value;
    const res = await fetch('/admin/users/2/password', { method: 'POST', body: new URLSearchParams({ _csrf: csrf, password: 'hijacked1' }) });
    return res.text();
  });
  expect(text).toContain('Only the admin can do that.');
});

test('players change their own password, from 6 characters', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.getByRole('link', { name: 'Password' }).click();
  await expect(page.getByLabel('New password (6+ characters)')).toBeVisible();
  await changeOwnPassword(page, PLAYER_PASSWORD, 'bryn-new');
  await expect(toasts(page)).toContainText('Password changed.');
  await expectSignInFails(page, 'bryn', PLAYER_PASSWORD);
  await signIn(page, 'bryn', 'bryn-new');
  await expect(page).toHaveURL(/\/shop(\/\d+)?$/);
});
