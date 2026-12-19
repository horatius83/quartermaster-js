import fs from 'node:fs';
import { test, expect, signIn, signInAsDm, toasts, TAMSIN, WREN } from './fixtures.js';
import type { Page } from '@playwright/test';

// The seed: the catalog has a Longsword, a Potion of Healing, a Torch and a Bag of Holding, but no Bag of Marbles. Wren
// has none of them. Bryn has nine stacks, one a "+1, “Heartwarden”" Longsword.

/** Choose a CSV file in the import form on a character's pack page, and go on to check its items. */
async function upload(page: Page, character: number, csv: string | Buffer): Promise<void> {
  await page.goto(`/dm/inventory/${character}`);
  await page.getByText('Import items from a CSV file').click();
  await page.getByLabel('CSV file').setInputFiles({ name: 'pack.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  // app.js reads the file into the box, which is what's sent.
  await expect(page.getByLabel('Or paste it here')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Check the items' }).click();
  await expect(page.getByRole('heading', { name: /^Import into / })).toBeVisible();
}

/** The review page's line for this line of the file, and its item field. */
const line = (page: Page, n: number) => page.locator('.import-row').filter({ has: page.getByRole('checkbox', { name: `Add line ${n}:` }) });
const itemField = (page: Page, n: number) => page.getByLabel(`Line ${n}`, { exact: true });
const packRow = (page: Page, item: string) => page.locator('#inv-body tr', { hasText: item });

test('a DM imports a CSV file, sorting out the items the catalog doesn’t have', async ({ page }) => {
  await signInAsDm(page);
  await upload(page, WREN, 'Item,Qty,Notes\nLong sword,1,+1\nHealing potions,3,\nBag of Marbles,2,\nTorch,lots,\n');
  await expect(page.getByText('3 aren’t in the catalog.')).toBeVisible();
  await expect(line(page, 5)).toContainText('In the catalog');
  await expect(line(page, 5)).toContainText('The quantity “lots” isn’t a whole number');

  // One by its close match, one by searching the catalog, one new, and one left out.
  await line(page, 2).getByRole('button', { name: 'Longsword' }).click();
  await expect(itemField(page, 2)).toHaveValue('Longsword');
  await itemField(page, 3).fill('');
  await itemField(page, 3).pressSequentially('potion');
  await line(page, 3).getByRole('option', { name: /Potion of Healing/ }).click();
  await expect(itemField(page, 3)).toHaveValue('Potion of Healing');
  await line(page, 5).getByRole('checkbox').uncheck();

  // Checking again looks the names up anew, keeps the rest, and adds nothing.
  await page.getByRole('button', { name: 'Check the names again' }).click();
  await expect(page.getByText('1 isn’t in the catalog.')).toBeVisible();
  await expect(line(page, 2)).toContainText('The file says “Long sword”.');
  await expect(line(page, 5).getByRole('checkbox')).not.toBeChecked();

  await page.getByLabel('Weight of one Bag of Marbles, in pounds').fill('2');
  await page.getByLabel('Value of one Bag of Marbles').fill('1 sp');
  await page.getByRole('button', { name: 'Add to Wren Holloway’s pack' }).click();
  await expect(toasts(page)).toContainText('Added 6 items (3 lines) to Wren Holloway’s pack. 1 is new in the catalog.');
  await expect(packRow(page, 'Longsword')).toContainText('+1');
  await expect(packRow(page, 'Potion of Healing').locator('output')).toHaveText('3');
  await expect(packRow(page, 'Bag of Marbles').locator('output')).toHaveText('2');
  await expect(packRow(page, 'Bag of Marbles')).toContainText('1 sp');
  await expect(packRow(page, 'Torch')).toHaveCount(0);
});

test('a pack a player exports imports into another pack as it was', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  const downloading = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export my pack as a CSV file' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('bryn-ashvale-pack.csv');
  const csv = fs.readFileSync(await download.path());

  await signInAsDm(page);
  await upload(page, TAMSIN, csv);
  await expect(page.getByText('9 lines in the file.')).toContainText('Every item is in the catalog.');
  await page.getByRole('button', { name: 'Add to Tamsin Reed’s pack' }).click();
  await expect(toasts(page)).toContainText('(9 lines) to Tamsin Reed’s pack.');
  await expect(packRow(page, 'Longsword')).toContainText('+1, “Heartwarden”');
  // Tamsin's own 5 and Bryn's 6.
  await expect(packRow(page, 'Rations (1 day)').locator('output')).toHaveText('11');
});

for (const [name, viewport] of [
  ['a small laptop', { width: 1024, height: 900 }],
  ['a phone', { width: 375, height: 900 }],
] as const) {
  test(`an import’s search results and choices aren’t cut off on ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await signInAsDm(page);
    // A single line, so the list drops past the end of the lines.
    await upload(page, WREN, 'Item\nHealing potions');
    await line(page, 2).getByRole('checkbox').evaluate((el) => el.scrollIntoView({ block: 'start' }));

    // toBeInViewport() counts what a scrolling box around it hides, too. Soft, so each thing cut off is reported.
    await expect.soft(line(page, 2).getByRole('button', { name: 'Potion of Healing' })).toBeInViewport({ ratio: 0.99 });
    await expect.soft(page.getByLabel('Category of Healing potions')).toBeInViewport({ ratio: 0.99 });
    await expect.soft(page.getByLabel('Value of one Healing potions')).toBeInViewport({ ratio: 0.99 });

    await itemField(page, 2).fill('');
    await itemField(page, 2).pressSequentially('o');
    const list = line(page, 2).getByRole('listbox');
    await expect(list.getByRole('option')).not.toHaveCount(0);
    await expect.soft(list).toBeInViewport({ ratio: 0.99 });
  });
}
