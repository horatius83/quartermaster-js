import { test, expect, signIn, signInAsDm, toasts, BRYN, TAMSIN, WREN, SELA } from './fixtures.js';
import type { Locator, Page } from '@playwright/test';

// The seed: Bryn has 3 Potions of Healing, 6 Rations and a "+1, “Heartwarden”" Longsword; Tamsin has 5 Rations;
// Wren has no potions. Sela is in the other campaign.

const packRow = (page: Page, item: string) => page.locator('tbody tr', { hasText: item }).first();
// The count in a pack row's Qty column, between its − and + buttons.
const qtyCell = (row: Locator) => row.locator('td').nth(2).locator('output');

/** Open a pack row's Give… form, and give $qty of it to $to. */
async function give(row: Locator, qty: string, to: string): Promise<void> {
  const form = row.locator('details').filter({ hasText: 'Give…' });
  await form.getByText('Give…').click();
  await form.getByLabel('How many').fill(qty);
  await form.getByRole('combobox').selectOption({ label: to });
  await form.getByRole('button', { name: 'Give', exact: true }).click();
}

test('a player gives items to someone else in the party', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  const potions = packRow(page, 'Potion of Healing');
  await potions.locator('details').filter({ hasText: 'Give…' }).getByText('Give…').click();
  // Only the rest of their own party: not themself, not another campaign's characters.
  await expect(potions.getByRole('combobox').locator('option')).toHaveText(['Choose…', 'Oskar Vell', 'Tamsin Reed', 'Wren Holloway']);
  await potions.getByText('Give…').click();

  await give(potions, '2', 'Wren Holloway');
  await expect(toasts(page)).toContainText('Gave 2 × Potion of Healing to Wren Holloway.');
  await expect(qtyCell(packRow(page, 'Potion of Healing'))).toHaveText('1');
  await page.goto('/history');
  await expect(page.locator('tbody tr', { hasText: 'To Wren Holloway' })).toContainText('Potion of Healing');

  await signIn(page, 'wren');
  await page.goto('/pack');
  await expect(qtyCell(packRow(page, 'Potion of Healing'))).toHaveText('2');
  await page.goto('/history');
  await expect(page.locator('tbody tr', { hasText: 'From Bryn Ashvale' })).toContainText('Received');

  await signInAsDm(page);
  await page.goto(`/dm/inventory/${WREN}`);
  await expect(page.locator('#inv-body tr', { hasText: 'Potion of Healing' }).locator('output')).toHaveText('2');
});

test('a whole stack moves with its notes and joins the receiver’s matching stack', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  await give(packRow(page, 'Rations (1 day)'), '6', 'Tamsin Reed');
  await expect(toasts(page)).toContainText('Gave 6 × Rations (1 day) to Tamsin Reed.');
  await expect(page.locator('tbody tr', { hasText: 'Rations (1 day)' })).toHaveCount(0);
  await give(packRow(page, 'Longsword'), '1', 'Tamsin Reed');
  await expect(toasts(page)).toContainText('Longsword');

  await signInAsDm(page);
  await page.goto(`/dm/inventory/${TAMSIN}`);
  await expect(page.locator('#inv-body tr', { hasText: 'Rations (1 day)' })).toHaveCount(1);
  await expect(page.locator('#inv-body tr', { hasText: 'Rations (1 day)' }).locator('output')).toHaveText('11');
  await expect(page.locator('#inv-body tr', { hasText: 'Longsword' })).toContainText('+1, “Heartwarden”');
  await page.goto(`/dm/inventory/${BRYN}`);
  await expect(page.locator('#inv-body tr', { hasText: 'Longsword' })).toHaveCount(0);
});

test('items on offer to sell can’t be given away', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  const row = packRow(page, 'Potion of Healing');
  await row.getByText('Sell…').click();
  await row.getByLabel('How many').first().fill('2');
  await row.getByLabel('Asking price, for all').fill('80 gp');
  await row.getByRole('button', { name: 'Offer to the DM' }).click();
  await expect(page.locator('#sales')).toContainText('2 × Potion of Healing');

  const form = packRow(page, 'Potion of Healing').locator('details').filter({ hasText: 'Give…' });
  await form.getByText('Give…').click();
  const qty = form.getByLabel('How many');
  await expect(qty).toHaveAttribute('max', '1');
  await qty.evaluate((el) => el.removeAttribute('max'));
  await qty.fill('2');
  await form.getByRole('combobox').selectOption({ label: 'Wren Holloway' });
  await form.getByRole('button', { name: 'Give', exact: true }).click();
  await expect(toasts(page)).toContainText('There’s only 1 that can go.');
  await expect(qtyCell(packRow(page, 'Potion of Healing'))).toHaveText('3');
});

test('a player can’t give to a character outside their campaign', async ({ page }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');
  const form = packRow(page, 'Potion of Healing').locator('details').filter({ hasText: 'Give…' });
  await form.getByText('Give…').click();
  // A tampered form naming the other campaign's Sela, or Bryn themself.
  const to = form.getByRole('combobox');
  await to.evaluate((el, id) => { (el as HTMLSelectElement).options[0]!.value = String(id); }, SELA);
  await form.getByRole('button', { name: 'Give', exact: true }).click();
  await expect(toasts(page)).toContainText('Pick who should get it.');

  const again = packRow(page, 'Potion of Healing').locator('details').filter({ hasText: 'Give…' });
  await again.getByText('Give…').click();
  await again.getByRole('combobox').evaluate((el, id) => { (el as HTMLSelectElement).options[0]!.value = String(id); }, BRYN);
  await again.getByRole('button', { name: 'Give', exact: true }).click();
  await expect(toasts(page)).toContainText('That’s already in your pack.');
  await expect(qtyCell(packRow(page, 'Potion of Healing'))).toHaveText('3');
});

test('a pack drawn before the receiver left the party refuses the gift rather than failing', async ({ page, openPage }) => {
  await signIn(page, 'bryn');
  await page.goto('/pack');

  const dm = await openPage();
  dm.on('dialog', (dialog) => dialog.accept());
  await signInAsDm(dm);
  await dm.goto('/dm/party');
  await dm.locator(`#party-${WREN}`).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dm.locator(`#party-${WREN}`)).toHaveCount(0);

  await give(packRow(page, 'Potion of Healing'), '1', 'Wren Holloway');
  await expect(toasts(page)).toContainText('Pick who should get it.');
  await expect(qtyCell(packRow(page, 'Potion of Healing'))).toHaveText('3');
});
