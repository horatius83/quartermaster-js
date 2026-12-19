import { test, expect, signIn, signInAsDm, toasts, BRYN } from './fixtures.js';

// What public/assets/app.js and the layout ask of htmx for every page: which request goes when several are made, what
// a failure leaves behind, and what Back shows.

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('text typed while a slow search runs is searched for next, not what was typed first', async ({ page }) => {
  await signInAsDm(page);
  await page.goto('/dm/catalog');
  await page.route(/\/dm\/catalog\?/, async (route) => {
    await wait(1200);
    await route.continue();
  });
  const search = page.getByLabel('Search');
  // The first is on its way while the next two are made.
  for (const text of ['l', 'lo', 'torch']) {
    await search.fill(text);
    await page.waitForTimeout(400);
  }
  await expect(page.locator('#catalog-body input[name="name"]')).toHaveCount(1);
  await expect(page.locator('#catalog-body input[name="name"]')).toHaveValue('Torch');
  await expect(page).toHaveURL(/q=torch/);
});

test('two quick adds to a cart both show in it', async ({ page }) => {
  await signIn(page, 'bryn');
  let adds = 0;
  await page.route(/\/shop\/\d+\/add$/, async (route) => {
    const reply = await route.fetch(); // both saved in order; the second's reply arrives after the first is drawn
    await wait(500 * ++adds);
    await route.fulfill({ response: reply });
  });
  const buttons = page.getByRole('button', { name: /^Add .+ to cart$/ });
  const names = await buttons.evaluateAll((all) => all.slice(0, 2).map((b) => b.getAttribute('aria-label')!.replace(/^Add (.+) to cart$/, '$1')));
  await buttons.nth(0).click();
  await buttons.nth(1).click();
  for (const name of names) await expect(page.locator('#cart')).toContainText(name);
});

test('turning down a confirm sends nothing, and accepting it removes the row', async ({ openPage }) => {
  const page = await openPage();
  await signInAsDm(page);
  await page.goto(`/dm/inventory/${BRYN}`);
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') posts.push(request.url());
  });
  const rows = page.locator('#inv-body tr[id]');
  const before = await rows.count();
  const remove = rows.first().getByRole('button', { name: 'Remove', exact: true });

  page.once('dialog', (dialog) => dialog.dismiss());
  await remove.click();
  await page.waitForTimeout(300);
  expect(posts).toEqual([]);
  await expect(rows).toHaveCount(before);

  const asked: string[] = [];
  page.once('dialog', (dialog) => {
    asked.push(dialog.message());
    return dialog.accept();
  });
  await remove.click();
  // The reply is only the out-of-band total, so nothing is left for the row.
  await expect(rows).toHaveCount(before - 1);
  expect(asked).toHaveLength(1);
  expect(posts).toHaveLength(1);
});

test('taps still waiting are saved before a link is followed', async ({ page }) => {
  await signInAsDm(page);
  await page.goto(`/dm/inventory/${BRYN}`);
  const stepper = page.locator('#inv-body .stepper').first();
  const key = await stepper.getAttribute('data-step-key');
  const count = Number(await stepper.locator('output').textContent());
  await stepper.locator('[data-step="1"]').click();
  await stepper.locator('[data-step="1"]').click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Dashboard' }).click();
  await expect(page).toHaveURL(/\/dm$/);
  await page.goto(`/dm/inventory/${BRYN}`);
  await expect(page.locator(`.stepper[data-step-key="${key}"] output`)).toHaveText(String(count + 2));
});

test('a server error or a lost connection says so and leaves the page as it was', async ({ page }) => {
  await signInAsDm(page);
  await page.goto('/dm/catalog');
  const rows = page.locator('#catalog-body tr');
  const before = await rows.count();

  await page.route(/\/dm\/catalog\?/, (route) => route.fulfill({ status: 500, contentType: 'text/html', body: '<h1>Broken</h1>' }));
  await page.locator('#cat-filter').selectOption({ label: 'Weapon' });
  await expect(toasts(page)).toContainText('The server had trouble (500).');
  await expect(rows).toHaveCount(before);
  await expect(page).toHaveURL(/\/dm\/catalog$/);

  // A link too, which would otherwise replace the whole page.
  await page.route(/\/dm\/carts$/, (route) => route.abort('connectionfailed'));
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Cart/ }).click();
  await expect(toasts(page)).toContainText('Could not reach the server.');
  await expect(rows).toHaveCount(before);
});

test('Back shows the page as it is now, and the sign-in page once signed out', async ({ page }) => {
  await signInAsDm(page);
  await page.goto('/dm/catalog');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const price = page.locator('#catalog-body tr').filter({ has: page.locator('input[name="name"][value="Torch"]') }).getByLabel('Price');
  await price.fill('9 gp');
  await price.blur();
  await expect(toasts(page)).toContainText('Saved Torch.');
  await nav.getByRole('link', { name: 'Dashboard' }).click();
  await expect(page).toHaveURL(/\/dm$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/dm\/catalog$/);
  await expect(price).toHaveValue('9 gp');
  await page.goForward();
  await expect(page).toHaveURL(/\/dm$/);
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Item catalog');

  await page.context().clearCookies();
  await page.goBack();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel('Username')).toBeVisible();
});
