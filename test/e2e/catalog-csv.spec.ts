import { test, expect, signInAsDm, toasts } from './fixtures.js';
import type { Page } from '@playwright/test';

// The seed's catalog has a Longsword, but no Moon Lantern, Bag of Marbles or Chalk.

/** Choose a CSV file in the catalog page's import form, and go on to check its items. */
async function upload(page: Page, csv: string): Promise<void> {
  await page.goto('/dm/catalog');
  await page.getByText('Import items from a CSV file').click();
  await page.getByLabel('CSV file').setInputFiles({ name: 'items.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  // app.js reads the file into the box, which is what's sent.
  await expect(page.getByLabel('Or paste it here')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Check the items' }).click();
  await expect(page.getByRole('heading', { name: 'Import into the Item Catalog' })).toBeVisible();
}

/** The review page's line for this line of the file. */
const line = (page: Page, n: number) => page.locator('.import-row').filter({ has: page.getByRole('checkbox', { name: `Add line ${n}:` }) });

test('a DM adds a CSV file’s items to the catalog, putting right what couldn’t be used', async ({ page }) => {
  await signInAsDm(page);
  await upload(
    page,
    'Name,Category,Weight,Price,Description,Tags\n' +
      'Moon Lantern,Consumables,2,15 gp,"Glows, faintly","light, magic"\n' +
      'Longsword,Weapons,3,99 gp,,\n' +
      'Bag of Marbles,Toys,2,cheap,,\n' +
      'Chalk,,,1 cp,,\n',
  );
  await expect(page.getByText('1 is already in the catalog')).toBeVisible();
  await expect(line(page, 3)).toContainText('Already in the catalog');
  await expect(line(page, 3).getByRole('checkbox')).not.toBeChecked();
  await line(page, 5).getByRole('checkbox').uncheck();

  // Nothing goes in while a line still has a problem, and what's been changed is kept.
  await page.getByRole('button', { name: 'Add to the catalog' }).click();
  await expect(toasts(page)).toContainText('Nothing has been added yet.');
  await expect(line(page, 4)).toContainText('There’s no “Toys” category. Choose one.');
  await expect(line(page, 5).getByRole('checkbox')).not.toBeChecked();

  await page.getByLabel('Category of Bag of Marbles').selectOption('Adventuring Gear');
  await page.getByLabel('Price of Bag of Marbles').fill('1 sp');
  // The file's Longsword, as an item of its own.
  await page.getByLabel('Line 3', { exact: true }).fill('Moonlit Longsword');
  await line(page, 3).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Add to the catalog' }).click();
  await expect(toasts(page)).toContainText('Added 3 items to the catalog.');
  await expect(page).toHaveURL(/\/dm\/catalog$/);

  const search = page.getByRole('searchbox', { name: 'Search' });
  const rows = page.locator('#catalog-body tr');
  await search.fill('Moon Lantern');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByLabel('Price')).toHaveValue('15 gp');
  await expect(rows.getByLabel('Description')).toHaveValue('Glows, faintly');
  await expect(rows.getByLabel('Tags')).toHaveValue('light, magic');
  await search.fill('Longsword');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#catalog-body input[value="99 gp"]')).toHaveCount(1);
  await search.fill('Chalk');
  await expect(page.locator('#catalog-body')).toContainText('No items match.');
});

for (const [name, viewport] of [
  ['a small laptop', { width: 1024, height: 900 }],
  ['a phone', { width: 375, height: 900 }],
] as const) {
  test(`a catalog import’s fields aren’t cut off on ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await signInAsDm(page);
    await upload(page, 'Name,Category,Price\nMoon Lantern,Toys,cheap\nLongsword,,');
    await line(page, 2).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    // Soft, so each thing cut off is reported.
    for (const field of ['Category of', 'Price of', 'Description of', 'Tags of']) {
      await expect.soft(page.getByLabel(`${field} Moon Lantern`)).toBeInViewport({ ratio: 0.99 });
    }
    await expect.soft(page.getByLabel('Line 2', { exact: true })).toBeInViewport({ ratio: 0.99 });
    // Every field keeps to the right of the checkboxes, with room to read what's in it.
    const tick = (await line(page, 2).getByRole('checkbox').boundingBox())!;
    for (const field of await line(page, 2).locator('input:visible:not([type=checkbox]), select, textarea').all()) {
      const box = (await field.boundingBox())!;
      expect.soft(box.x).toBeGreaterThan(tick.x + tick.width);
      expect.soft(box.width).toBeGreaterThan(80);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}

test('a catalog import left unfinished can be carried on with, and Enter or a double click adds nothing extra', async ({ page }) => {
  await signInAsDm(page);
  await upload(page, 'Name,Price\nMoon Lantern,5 gp\nChalk,1 cp');
  await page.getByLabel('Price of Chalk').fill('2 cp');
  await page.getByLabel('Price of Chalk').press('Enter');
  await page.waitForTimeout(500);
  await expect(page.getByRole('heading', { name: 'Import into the Item Catalog' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Carry on with it' }).click();
  await expect(page.getByLabel('Price of Chalk')).toHaveValue('2 cp');
  await page.getByRole('button', { name: 'Add to the catalog' }).dblclick();
  await expect(toasts(page)).toContainText('Added 2 items to the catalog.');
  await expect(page.getByRole('heading', { name: 'Item catalog' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Carry on with it' })).toBeHidden();
});
