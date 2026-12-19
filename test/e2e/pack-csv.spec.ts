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

const addButton = (page: Page) => page.getByRole('button', { name: 'Add to Wren Holloway’s pack' });

test('a double click on Add puts the items in the pack once', async ({ page }) => {
  await signInAsDm(page);
  await upload(page, WREN, 'Item,Qty\nTorch,1\n' + Array.from({ length: 40 }, (_, i) => `Trinket no. ${i},1`).join('\n'));
  await addButton(page).dblclick();
  await expect(toasts(page)).toContainText('Added 41 items (41 lines)');
  // Time for a second import to land, if one was sent.
  await page.waitForTimeout(1500);
  await page.goto(`/dm/inventory/${WREN}`);
  await expect(packRow(page, 'Torch').locator('output')).toHaveText('1');
});

test('Enter in a review page’s fields adds nothing', async ({ page }) => {
  await signInAsDm(page);
  await upload(page, WREN, 'Item,Qty\nHealing brew,1\nTorch,4');
  await itemField(page, 2).fill('');
  await itemField(page, 2).pressSequentially('potion');
  await expect(line(page, 2).getByRole('option').first()).toBeVisible();
  await itemField(page, 2).press('Enter');
  await page.getByLabel('Quantity of Torch').press('Enter');
  await page.waitForTimeout(500);
  await expect(page.getByRole('heading', { name: /^Import into / })).toBeVisible();
  // With a suggestion highlighted, Enter still picks it.
  await itemField(page, 2).press('ArrowDown');
  await itemField(page, 2).press('Enter');
  await expect(itemField(page, 2)).toHaveValue('Potion of Healing');
});

test('an import left by Back, a link or a reload can be carried on with', async ({ page }) => {
  await signInAsDm(page);
  await upload(page, WREN, 'Item,Qty\nBag of Marbles,1\nTorch,4');
  const carryOn = page.getByRole('button', { name: 'Carry on with it' });
  for (const leave of [
    () => page.reload(),
    () => page.goBack(),
    () => page.getByRole('link', { name: 'Back to the pack' }).click(),
    async () => {
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Item catalog' }).click();
      await expect(page.getByRole('heading', { name: 'Item catalog' })).toBeVisible();
      await page.goBack();
    },
  ]) {
    await page.getByLabel('Quantity of Torch').fill('7');
    await page.getByLabel('Value of one Bag of Marbles').fill('3 sp');
    await line(page, 2).getByRole('checkbox').uncheck();
    await leave();
    await carryOn.click();
    await expect(page.getByRole('heading', { name: /^Import into / })).toBeVisible();
    await expect(page.getByLabel('Quantity of Torch')).toHaveValue('7');
    await expect(page.getByLabel('Value of one Bag of Marbles')).toHaveValue('3 sp');
    await expect(line(page, 2).getByRole('checkbox')).not.toBeChecked();
    await line(page, 2).getByRole('checkbox').check();
  }
  await addButton(page).click();
  await expect(toasts(page)).toContainText('(2 lines)');
  await expect(page.getByLabel('CSV file')).toHaveCount(1);
  await expect(carryOn).toBeHidden();

  // Cancelled, or discarded later, it isn't offered again.
  await upload(page, WREN, 'Item\nTorch');
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: /^Import into / })).toHaveCount(0);
  await expect(carryOn).toBeHidden();
  await upload(page, WREN, 'Item\nTorch');
  await page.getByRole('link', { name: 'Back to the pack' }).click();
  await page.getByRole('button', { name: 'Discard it' }).click();
  await expect(carryOn).toBeHidden();
  await page.reload();
  await expect(page.getByLabel('CSV file')).toHaveCount(1);
  await expect(carryOn).toBeHidden();
});

test('a line cleared and unticked doesn’t hold up the rest', async ({ page }) => {
  await signInAsDm(page);
  await upload(page, WREN, 'Item,Qty\nBag of Marbles,1\nTorch,4');
  await itemField(page, 2).fill('');
  await line(page, 2).getByRole('checkbox').uncheck();
  await addButton(page).click();
  await expect(toasts(page)).toContainText('Added 4 items (1 line)');
});

test('what a line says it will use goes when its name is changed', async ({ page }) => {
  await signInAsDm(page);
  await upload(page, WREN, 'Item\nLong sword');
  const pick = line(page, 2).getByRole('button', { name: 'Longsword' });
  await pick.click();
  await expect(line(page, 2)).toContainText('Will use the catalog’s Longsword.');
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await itemField(page, 2).fill('Longsword +1');
  await expect(line(page, 2)).not.toContainText('Will use the catalog’s');
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
});

test('files as Excel saves them, and cells pasted from a sheet, read as they were', async ({ page }) => {
  await signInAsDm(page);
  // "CSV (Comma delimited)" on Windows: not UTF-8. 0x92 is ’ and 0xe9 is é.
  await upload(page, WREN, Buffer.from('Item,Notes\nSmith\x92s hammer,Ren\xe9e\x92s\n', 'latin1'));
  await expect(itemField(page, 2)).toHaveValue('Smith’s hammer');
  await expect(page.getByLabel('Notes on Smith’s hammer')).toHaveValue('Renée’s');
  // "Unicode Text": UTF-16, separated by tabs.
  await upload(page, WREN, Buffer.from('\ufeffItem\tNotes\r\nTorch\tRenée’s\r\n', 'utf16le'));
  await expect(page.getByLabel('Notes on Torch')).toHaveValue('Renée’s');
  // Where the comma is the decimal mark. A break in a cell becomes a space.
  await upload(page, WREN, 'Item;Quantity;Notes;Remarks\nTorch;"2,5";"50 ft\nsilk";old\n');
  await expect(line(page, 2)).toContainText('The quantity “2,5” isn’t a whole number');
  await expect(page.getByLabel('Notes on Torch')).toHaveValue('50 ft silk');
  await expect(page.getByText('Columns not used: Remarks.')).toBeVisible();
});

test('a name typed with the other apostrophe is the catalog’s item', async ({ page }) => {
  await signInAsDm(page);
  await page.goto('/dm/catalog');
  await page.getByLabel('New item').fill('Smith’s hammer');
  await page.getByRole('button', { name: 'Add item' }).click();
  await expect(toasts(page)).toContainText('Added Smith’s hammer');
  await upload(page, WREN, "Item\nSmith's hammer");
  await expect(line(page, 2)).toContainText('In the catalog');
  await addButton(page).click();
  await expect(toasts(page)).toContainText('Added 1 item (1 line) to Wren Holloway’s pack.');
  await expect(packRow(page, 'Smith’s hammer')).toHaveCount(1);
});
