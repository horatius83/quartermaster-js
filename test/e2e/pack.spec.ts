import { test, expect, signIn, signInAsDm, toasts, BRYN } from './fixtures.js';
import type { Page } from '@playwright/test';

// The seed: Bryn has 3 Potions of Healing and 6 Rations.

const row = (page: Page, item: string) => page.locator('tbody tr', { hasText: item }).first();
const count = (page: Page, item: string) => row(page, item).locator('output');
const use = (page: Page, item: string) => row(page, item).getByRole('button', { name: `Use one ${item}` });
const putBack = (page: Page, item: string) => row(page, item).getByRole('button', { name: `Put back one ${item}` });

test('quick taps use them up as one change, and the last can be put back', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  await expect(count(page, 'Potion of Healing')).toHaveText('3');
  const saved = page.waitForResponse((r) => r.url().endsWith('/qty'));
  for (const n of ['2', '1']) {
    await use(page, 'Potion of Healing').click();
    await expect(count(page, 'Potion of Healing')).toHaveText(n);
  }
  await saved;
  await expect(page.locator('#carried')).toContainText('Total carried');

  // The last one: the row stays at 0, with − doing nothing, until the page is loaded again.
  await use(page, 'Potion of Healing').click();
  await expect(count(page, 'Potion of Healing')).toHaveText('0');
  await expect(use(page, 'Potion of Healing')).toHaveAttribute('aria-disabled', 'true');
  await expect(row(page, 'Potion of Healing')).toContainText('Used up');
  const back = page.waitForResponse((r) => r.url().endsWith('/pack/put-back'));
  await putBack(page, 'Potion of Healing').click();
  await back;
  await expect(row(page, 'Potion of Healing')).not.toContainText('Used up');

  await page.reload();
  await expect(count(page, 'Potion of Healing')).toHaveText('1');
  await signInAsDm(page);
  await page.goto(`/dm/history/${BRYN}`);
  const changes = page.locator('tbody tr', { hasText: 'Count changed' });
  await expect(changes).toHaveCount(2);
  await expect(changes.nth(0)).toContainText('+1');
  await expect(changes.nth(1)).toContainText('−3');
});

test('taps still waiting are sent before a link to another page', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  await use(page, 'Rations (1 day)').click();
  await use(page, 'Rations (1 day)').click();
  await page.getByRole('link', { name: 'History' }).click();
  await expect(page.locator('tbody tr', { hasText: 'Count changed' }).first()).toContainText('−2');
  await page.goto('/pack');
  await expect(count(page, 'Rations (1 day)')).toHaveText('4');
});

test('taps still waiting go before a form sent straight after them', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  await use(page, 'Rations (1 day)').click();
  const sell = row(page, 'Potion of Healing').locator('details', { hasText: 'Sell…' });
  await sell.getByText('Sell…').click();
  await sell.getByLabel('How many').fill('1');
  await sell.getByLabel('Asking price, for all').fill('40 gp');
  await sell.getByRole('button', { name: 'Offer to the DM' }).click();
  await expect(toasts(page)).toContainText('Offered 1 × Potion of Healing');
  await expect(count(page, 'Rations (1 day)')).toHaveText('5');
});

test('arrows bought by the bundle go in the pack as single arrows', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.getByRole('link', { name: 'Fletcher’s Rest' }).click();
  await page.getByRole('button', { name: 'Add Arrows (20) to cart' }).click();
  await page.locator('#cart').getByRole('button', { name: 'Send to DM for approval' }).click();
  await expect(page.locator('#cart')).toContainText('Waiting on your DM.');

  await signInAsDm(page);
  await page.goto('/dm/carts');
  await page.locator('article', { hasText: 'Bryn Ashvale' }).getByRole('button', { name: 'Approve' }).click();
  await expect(toasts(page)).toContainText('Bryn Ashvale paid 1 gp');

  await signIn(page, 'bryn');
  await page.goto('/pack');
  await expect(count(page, 'Arrows')).toHaveText('20');
  await expect(page.locator('tbody')).not.toContainText('Arrows (20)');
  await use(page, 'Arrows').click();
  await expect(count(page, 'Arrows')).toHaveText('19');
});
