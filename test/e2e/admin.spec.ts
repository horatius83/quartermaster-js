import type { Page } from '@playwright/test';
import { test, expect, loadSrd, signIn, signInAsAdmin, signInAsDm, toasts, BRYN } from './fixtures.js';
import { dropSrdItem, misfileSrdItems, readMovedSrdItems, resetDatabase } from './harness/harness.js';

const userRow = (page: Page, username: string) =>
  page.getByRole('table', { name: 'All logins' }).getByRole('row').filter({ has: page.getByText(username, { exact: true }) });

async function addLogin(page: Page, username: string, password: string, role: 'Dungeon Master' | 'Admin' = 'Dungeon Master') {
  await page.goto('/admin/users');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password (8+ characters)').fill(password);
  await page.getByLabel('Role').selectOption({ label: role });
  await page.getByRole('button', { name: 'Add login' }).click();
}

async function startCampaign(page: Page, name: string, system: string) {
  await page.goto('/dm/campaigns');
  await page.getByLabel('New campaign').fill(name);
  await page.locator('form', { has: page.getByLabel('New campaign') }).getByLabel(/^System/).selectOption({ label: system });
  await page.getByRole('button', { name: 'Start campaign' }).click();
  await expect(page).toHaveURL(/\/dm\/party$/);
}

test('the admin signs in to the dashboard, and the SRD loaders say what they’d add', async ({ page }) => {
  await signInAsAdmin(page);
  await expect(page).toHaveURL(/\/admin$/);
  const five = page.getByRole('article', { name: '5e SRD', exact: true });
  const threeFive = page.getByRole('article', { name: '3.5e SRD' });
  const fiveGear = five.getByRole('region', { name: 'Weapons, armor and gear' });
  const fiveMagic = five.getByRole('region', { name: 'Magic items' });
  // The demo's 5e catalog has some SRD gear and a few magic items already; its 3.5e catalog has none.
  await expect(fiveGear).toContainText('Partly loaded');
  await expect(fiveMagic).toContainText('Partly loaded');
  await expect(threeFive.getByRole('region', { name: 'Weapons, armor and gear' })).toContainText('Not loaded');
  await expect(threeFive.getByRole('region', { name: 'Magic items' })).toContainText('Not loaded');
  await expect(fiveGear.getByRole('button', { name: 'Load 5e SRD gear' })).toBeEnabled();

  await fiveGear.getByRole('button', { name: 'Load 5e SRD gear' }).click();
  await expect(toasts(page)).toContainText(/Added \d+ 5e SRD gear items and skipped \d+ already in the catalog\./);
  await expect(fiveGear).toContainText('Loaded');
  await expect(fiveGear).toContainText('There’s nothing to add.');
  await expect(fiveGear.getByRole('button', { name: 'Load 5e SRD gear' })).toBeDisabled();
  // Loading the gear leaves the magic items to be loaded on their own.
  await expect(fiveMagic).toContainText('Partly loaded');
  await expect(fiveMagic.getByRole('button', { name: 'Load 5e SRD magic items' })).toBeEnabled();
  await expect(threeFive.getByRole('button', { name: 'Load 3.5e SRD gear' })).toBeEnabled();

  // Asking anyway, as a page from before or a hand-made request might, adds nothing and says so. A form from
  // before magic items sends no set, and means the gear.
  const token = await page.locator('input[name="_csrf"]').first().getAttribute('value');
  await page.request.post('/admin/srd', { form: { edition: '5e', _csrf: token! }, maxRedirects: 0 });
  await page.reload();
  await expect(toasts(page)).toContainText(/Added 0 5e SRD gear items and skipped \d+ already in the catalog\./);
  await page.request.post('/admin/srd', { form: { edition: 'pf1e', set: 'gear', _csrf: token! }, maxRedirects: 0 });
  await page.reload();
  await expect(toasts(page)).toContainText('There are no SRD items to load for Pathfinder 1e.');
  await page.request.post('/admin/srd', { form: { edition: '5e', set: 'mounts', _csrf: token! }, maxRedirects: 0 });
  await page.reload();
  await expect(toasts(page)).toContainText('There are no SRD items of that kind to load.');
});

test('the admin loads each system’s magic items, priced and tagged, without touching the DM’s', async ({ page }) => {
  await signInAsAdmin(page);
  const fiveMagic = page.getByRole('article', { name: '5e SRD', exact: true }).getByRole('region', { name: 'Magic items' });
  // The demo already has a Bag of Holding and a Potion of Healing of its own (its Driftglobe isn't in the SRD).
  await expect(fiveMagic).toContainText(/2 of \d+ magic items are in the 5e catalog/);
  await fiveMagic.getByRole('button', { name: 'Load 5e SRD magic items' }).click();
  await expect(toasts(page)).toContainText(/Added \d+ 5e SRD magic items and skipped 2 already in the catalog\./);
  await expect(fiveMagic).toContainText('Loaded');
  await expect(fiveMagic.getByRole('button', { name: 'Load 5e SRD magic items' })).toBeDisabled();

  const threeFiveMagic = page.getByRole('article', { name: '3.5e SRD' }).getByRole('region', { name: 'Magic items' });
  await threeFiveMagic.getByRole('button', { name: 'Load 3.5e SRD magic items' }).click();
  await expect(toasts(page)).toContainText(/Added \d+ 3\.5e SRD magic items\./);
  await expect(threeFiveMagic).toContainText('Loaded');
  // The 3.5e gear is still waiting for its own button.
  await expect(page.getByRole('article', { name: '3.5e SRD' }).getByRole('region', { name: 'Weapons, armor and gear' })).toContainText('Not loaded');

  await signInAsDm(page);
  const row = (name: string) => page.locator('#catalog-body tr').filter({ has: page.locator(`input[name="name"][value="${name}"]`) });
  // A 5e item is priced by its rarity, which is also a tag.
  await page.goto('/dm/catalog?q=Cloak+of+elvenkind');
  await expect(row('Cloak of elvenkind').getByLabel('Price')).toHaveValue('500 gp');
  await expect(row('Cloak of elvenkind').getByLabel('Tags')).toHaveValue('attunement, uncommon, wondrous');
  await expect(row('Cloak of elvenkind').getByLabel('Category').locator('option:checked')).toHaveText('Magic Item');
  // The demo's own items keep their prices: its Bag of Holding is free, where the SRD's would be 500 gp.
  await page.goto('/dm/catalog?q=Bag+of+holding');
  await expect(row('Bag of Holding').getByLabel('Price')).toHaveValue('0 gp');
  await page.goto('/dm/catalog?q=healing');
  await expect(row('Potion of greater healing').getByLabel('Price')).toHaveValue('500 gp');
});

test('loading takes a sentence about a missing table out of descriptions an earlier version left, and nothing else', async ({ page }) => {
  await loadSrd(page, '5e');
  // A lute loaded before that sentence was cut, with a note of the DM's own after it.
  const lute = page.locator('#catalog-body tr').filter({ has: page.locator('input[name="name"][value="Lute"]') }).getByLabel('Description');
  await page.goto('/dm/catalog?q=Lute');
  await lute.fill('Several of the most common types of musical instruments are shown on the table as examples. Bryn’s, with a cracked neck.');
  await lute.blur();
  await expect(toasts(page)).toContainText('Saved Lute.');

  await signInAsAdmin(page);
  const gear = page.getByRole('article', { name: '5e SRD', exact: true }).getByRole('region', { name: 'Weapons, armor and gear' });
  await expect(gear).toContainText('Needs tidying');
  await expect(gear).toContainText('1 description still mentions a table the catalog doesn’t have');
  await gear.getByRole('button', { name: 'Load 5e SRD gear' }).click();
  await expect(toasts(page)).toContainText('Added 0 5e SRD gear items and skipped');
  await expect(toasts(page)).toContainText('1 description lost a sentence about a table the catalog doesn’t have.');
  await expect(gear).toContainText('Loaded');
  await expect(gear.getByRole('button', { name: 'Load 5e SRD gear' })).toBeDisabled();

  await signInAsDm(page);
  await page.goto('/dm/catalog?q=Lute');
  await expect(lute).toHaveValue('Bryn’s, with a cracked neck.');
});

test('loading the 3.5e gear moves the nonmagical items an earlier version filed as magic, keeping the DM’s changes', async ({ page }) => {
  await loadSrd(page, '3.5e');
  // As the 3.5e magic items used to load them, with a DM's edits to Elven chain, the Darkwood shield moved to Gear,
  // and a Dwarven plate of the DM's own in Magic Item.
  await misfileSrdItems();
  const before = await readMovedSrdItems();

  await signInAsAdmin(page);
  const gear = page.getByRole('article', { name: '3.5e SRD' }).getByRole('region', { name: 'Weapons, armor and gear' });
  const form = gear.locator('form');
  await expect(gear).toContainText('Needs tidying');
  await expect(gear).toContainText('but 10 items an earlier version of the data loaded are still in the wrong category. Loading moves them from Magic Item to Weapon and Armor');
  await expect(form).toHaveAttribute('hx-confirm', 'Move 10 items from Magic Item to Weapon and Armor in the catalog every DM’s 3.5e campaigns share?');

  // With an item missing too, the confirmation names both.
  dropSrdItem('Gauntlet');
  await page.reload();
  await expect(gear).toContainText('Partly loaded');
  await expect(gear).toContainText('It also moves 10 items an earlier version of the data put in the wrong category from Magic Item to Weapon and Armor.');
  await expect(form).toHaveAttribute('hx-confirm', 'Add 1 3.5e SRD gear item to the catalog every DM’s 3.5e campaigns share, and move 10 items from Magic Item to Weapon and Armor?');
  await gear.getByRole('button', { name: 'Load 3.5e SRD gear' }).click();
  await expect(toasts(page)).toContainText('Added 1 3.5e SRD gear item and skipped');
  await expect(toasts(page)).toContainText('10 items moved from Magic Item to Weapon and Armor.');
  await expect(gear).toContainText('Loaded');
  await expect(gear.getByRole('button', { name: 'Load 3.5e SRD gear' })).toBeDisabled();

  const after = await readMovedSrdItems();
  // An untouched one is just as loading the gear would have made it.
  expect(after['Mithral shirt']).toEqual({ category: 'armor', weight: 10, tags: ['light'], description: expect.stringMatching(/^\+4 AC\. Max Dex \+6\. /) });
  expect(after['Cold iron longsword, masterwork']).toMatchObject({ category: 'weapon', weight: 4, tags: ['martial', 'melee', 'one-handed'] });
  // A tag the old row had that the new one has too is kept.
  expect(after['Adamantine breastplate']).toMatchObject({ category: 'armor', weight: 30, tags: ['medium'] });
  // The DM's description, weight and tag stay; only the old row's tags go.
  expect(after['Elven chain']).toEqual({ category: 'armor', weight: 18, tags: ['light', 'sela'], description: 'Sela’s, from the elves of Frostgate.' });
  // One the DM filed elsewhere is theirs, and so is one of their own without the SRD table's tags.
  expect(after['Darkwood shield']).toEqual(before['Darkwood shield']);
  expect(after['Dwarven plate']).toEqual(before['Dwarven plate']);
  expect(after['Dwarven plate']!.category).toBe('magic');
  // Alchemical silver's damage penalty is in its stats.
  expect(after['Silver dagger, masterwork']!.description).toContain('with -1 on damage rolls for alchemical silver (minimum 1)');
});

test('the admin can see every login', async ({ page }) => {
  await signInAsAdmin(page);
  await page.goto('/admin/users');
  await expect(userRow(page, 'dm')).toContainText('The Sunken Crown');
  await expect(userRow(page, 'dm')).toContainText('Winter’s Teeth');
  await expect(userRow(page, 'bryn')).toContainText('Bryn Ashvale');
  await expect(userRow(page, 'bryn')).toContainText('Player');
  // No delete button on your own login.
  await expect(userRow(page, 'admin').getByRole('button', { name: /Delete/ })).toHaveCount(0);
});

test('only the admin can open the admin pages', async ({ page }) => {
  for (const who of [() => signInAsDm(page), () => signIn(page, 'bryn')]) {
    await who();
    for (const path of ['/admin', '/admin/users', '/admin/log']) {
      await page.goto(path);
      await expect(page.getByText('Only the admin can do that.')).toBeVisible();
    }
  }
  // And the admin can't run campaigns.
  await signInAsAdmin(page);
  await page.goto('/dm');
  await expect(page.getByText('Only the DM can do that.')).toBeVisible();
});

test('a new DM sees only their own campaigns', async ({ page }) => {
  await signInAsAdmin(page);
  await addLogin(page, 'morgan', 'dungeon456');
  await expect(toasts(page)).toContainText('morgan can now sign in');
  await expect(userRow(page, 'morgan')).toContainText('DM');

  // With no campaign yet, every DM page sends morgan to start one, picking its system.
  await signIn(page, 'morgan', 'dungeon456');
  await expect(page).toHaveURL(/\/dm\/campaigns$/);
  await expect(toasts(page)).toContainText('Start a campaign first: give it a name and pick the system it plays.');
  await expect(page.locator('table.ledger')).toContainText('No campaigns yet.');
  await page.goto('/dm/catalog');
  await expect(page).toHaveURL(/\/dm\/campaigns$/);
  await startCampaign(page, 'Morgan’s Keep', '3.5e');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).not.toContainText('The Sunken Crown');
  await page.goto('/dm/campaigns');
  await expect(page.locator('tbody tr', { hasText: '3.5e' })).toHaveCount(1);
  await expect(page.locator('table.ledger')).not.toContainText('Winter’s Teeth');
  // The other DM's characters can't be reached by id either.
  await page.goto(`/dm/inventory/${BRYN}`);
  await expect(page.getByText('No such character.')).toBeVisible();
  // Nor can their campaign be switched to.
  const status = await page.evaluate(async () => {
    const csrf = (document.querySelector('input[name=_csrf]') as HTMLInputElement).value;
    const res = await fetch('/dm/campaigns/switch', { method: 'POST', body: new URLSearchParams({ _csrf: csrf, campaign_id: '1' }) });
    return res.status;
  });
  expect(status).toBe(404);
});

test('adding a login keeps the form when the username is taken', async ({ page }) => {
  await signInAsAdmin(page);
  await addLogin(page, 'bryn', 'whatever1', 'Admin');
  await expect(toasts(page)).toContainText('The username “bryn” is already taken.');
  await expect(page.getByLabel('Username')).toHaveValue('');
  await expect(page.getByLabel('Role')).toHaveValue('admin');
});

test('a DM whose campaigns still have a party can’t be deleted', async ({ page }) => {
  await signInAsAdmin(page);
  await page.goto('/admin/users');
  await userRow(page, 'dm').getByRole('button', { name: 'Delete dm' }).click();
  await expect(toasts(page)).toContainText('dm still runs');
  await expect(userRow(page, 'dm')).toBeVisible();
});

test('a DM whose campaign still has a party stash can’t be deleted', async ({ page }) => {
  await signInAsAdmin(page);
  await addLogin(page, 'morgan', 'dungeon456');
  await expect(toasts(page)).toContainText('morgan can now sign in');
  await signIn(page, 'morgan', 'dungeon456');
  await startCampaign(page, 'Morgan’s Keep', '5e');
  await page.goto('/dm/campaigns');
  await page.locator('tbody tr', { hasText: 'Running now' }).getByRole('button', { name: 'Share one purse' }).click();
  await expect(toasts(page)).toContainText('now shares one purse');
  await page.goto('/dm/party-stash');
  await page.getByRole('combobox', { name: 'Item' }).fill('Lantern');
  await page.getByRole('button', { name: 'Add to stash' }).click();
  await expect(toasts(page)).toContainText('Put 1 × Lantern in the party stash.');

  await signInAsAdmin(page);
  await page.goto('/admin/users');
  await userRow(page, 'morgan').getByRole('button', { name: 'Delete morgan' }).click();
  await expect(toasts(page)).toContainText('morgan still runs Morgan’s Keep');
  await expect(userRow(page, 'morgan')).toBeVisible();
});

test('deleting a DM with only empty campaigns removes them, and it is logged', async ({ page }) => {
  await signInAsAdmin(page);
  await addLogin(page, 'morgan', 'dungeon456');
  await expect(toasts(page)).toContainText('morgan can now sign in');
  await signIn(page, 'morgan', 'dungeon456');
  await startCampaign(page, 'Morgan’s Keep', '5e');
  await signInAsAdmin(page);
  await page.goto('/admin/users');
  await expect(userRow(page, 'morgan')).toContainText('Morgan’s Keep');
  await userRow(page, 'morgan').getByRole('button', { name: 'Delete morgan' }).click();
  await expect(toasts(page)).toContainText('Deleted morgan.');
  await expect(userRow(page, 'morgan')).toHaveCount(0);

  await page.goto('/admin/log');
  const rows = page.locator('table.ledger tbody tr');
  await expect(rows.nth(0)).toContainText('Deleted DM morgan');
  await expect(rows.nth(0)).toContainText('Empty campaigns deleted too: Morgan’s Keep');
  await expect(rows.nth(0)).toContainText('admin');
  await expect(rows.nth(1)).toContainText('Added DM morgan');

  // The deleted DM is signed out and can't sign back in.
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Username').fill('morgan');
  await page.getByLabel('Password').fill('dungeon456');
  await page.getByRole('button', { name: 'Open the ledger' }).click();
  await expect(page.getByRole('alert')).toContainText('don’t match');
});

test('the admin hands a campaign to another DM, and it is logged', async ({ page }) => {
  await signInAsAdmin(page);
  await addLogin(page, 'morgan', 'dungeon456');
  await expect(toasts(page)).toContainText('morgan can now sign in');
  const winter = page.getByRole('table', { name: 'Campaigns' }).getByRole('row').filter({ hasText: 'Winter’s Teeth' });
  await winter.getByLabel('DM running Winter’s Teeth').selectOption({ label: 'morgan' });
  await winter.getByRole('button', { name: 'Hand over' }).click();
  await expect(toasts(page)).toContainText('morgan now runs Winter’s Teeth.');
  await expect(userRow(page, 'morgan')).toContainText('Winter’s Teeth');
  await expect(userRow(page, 'dm')).not.toContainText('Winter’s Teeth');

  await page.goto('/admin/log');
  await expect(page.locator('table.ledger tbody tr').first()).toContainText('Handed a campaign to DM morgan');
  await expect(page.locator('table.ledger tbody tr').first()).toContainText('Winter’s Teeth, from DM dm');

  await signIn(page, 'morgan', 'dungeon456');
  await expect(page.getByRole('navigation', { name: 'Main' })).toContainText('Winter’s Teeth');
  await signInAsDm(page);
  await page.goto('/dm/campaigns');
  await expect(page.locator('table.ledger')).not.toContainText('Winter’s Teeth');
});

test('deleting a player keeps their character without a login', async ({ page }) => {
  await signInAsAdmin(page);
  await page.goto('/admin/users');
  await userRow(page, 'bryn').getByRole('button', { name: 'Delete bryn' }).click();
  await expect(toasts(page)).toContainText('Deleted bryn.');
  await page.goto('/admin/log');
  await expect(page.locator('table.ledger tbody tr').first()).toContainText('Bryn Ashvale stays in The Sunken Crown without a login');

  await signInAsDm(page);
  await page.goto('/dm/party');
  await expect(page.locator(`#party-${BRYN}`)).toContainText('none');
});

test('player logins the DM adds and removes are logged too', async ({ page }) => {
  await signInAsDm(page);
  await page.goto('/dm/party');
  await page.getByLabel('Character name').fill('Pip');
  await page.getByLabel('Player username').fill('pip');
  await page.getByLabel('Temporary password').fill('secret1');
  await page.getByRole('button', { name: 'Add to party' }).click();
  await expect(toasts(page)).toContainText('Pip has joined the party.');
  await page.getByRole('row').filter({ hasText: 'Pip' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Pip' })).toHaveCount(0);

  await signInAsAdmin(page);
  await page.goto('/admin/log');
  const rows = page.locator('table.ledger tbody tr');
  await expect(rows.nth(0)).toContainText('Deleted player pip');
  await expect(rows.nth(0)).toContainText('Pip left The Sunken Crown');
  await expect(rows.nth(1)).toContainText('Added player pip');
  await expect(rows.nth(1)).toContainText('Player for Pip in The Sunken Crown');
  await expect(rows.nth(1)).toContainText('dm');
});

test('a fresh install’s DM creates the admin account once', async ({ page }) => {
  await resetDatabase({ empty: true });
  await page.goto('/setup');
  await page.getByLabel('DM username').fill('dm');
  await page.getByLabel('Password (8+ characters)').fill('dungeon123');
  await page.getByLabel('Campaign name').fill('Shadows over Brindle');
  await page.getByRole('button', { name: 'Create DM account' }).click();
  await expect(page).toHaveURL(/\/dm\/party$/);

  await page.getByRole('link', { name: 'Create the admin account' }).click();
  await page.getByLabel('Admin username').fill('keeper');
  await page.getByLabel('Admin password (8+ characters)').fill('keeper123');
  await page.getByRole('button', { name: 'Create admin account' }).click();
  await expect(toasts(page)).toContainText('Admin account keeper created.');
  await expect(page.getByRole('link', { name: 'Create the admin account' })).toHaveCount(0);
  await page.goto('/dm/admin-account');
  await expect(page).toHaveURL(/\/dm$/);

  await signIn(page, 'keeper', 'keeper123');
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/users');
  await expect(userRow(page, 'dm')).toContainText('Shadows over Brindle');
  await page.goto('/admin/log');
  const rows = page.locator('table.ledger tbody tr');
  await expect(rows.nth(0)).toContainText('Added admin keeper');
  await expect(rows.nth(0)).toContainText('First admin, made by DM dm');
  await expect(rows.nth(1)).toContainText('Added DM dm');
});
