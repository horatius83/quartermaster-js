import { test, expect, signIn, signInAsDm } from './fixtures.js';

test('the DM shows a ship’s pack to its quartermaster alone, while the party sees each other’s', async ({ page, openPage }) => {
  await signInAsDm(page);
  await page.goto('/dm/campaigns');
  await page.getByLabel('Players see each other’s packs').first().check();
  await expect(page.getByText('can now see each other’s packs, under Party.')).toBeVisible();

  // The ship is a character without a login.
  await page.goto('/dm/party');
  await page.getByLabel('Character name').fill('The Gilded Gull');
  await page.getByRole('button', { name: 'Add to party' }).click();
  await page.getByRole('row', { name: /The Gilded Gull/ }).getByRole('link', { name: 'Pack' }).click();
  await expect(page.getByRole('heading', { name: 'The Gilded Gull’s Pack' })).toBeVisible();

  // The names only show once the DM picks players one by one.
  await page.getByText('Who can see this pack:').click();
  const bryn = page.getByRole('checkbox', { name: 'Bryn Ashvale' });
  await expect(page.getByRole('radio', { name: 'Follow the campaign setting (now: only you; every player once they have a login)' })).toBeChecked();
  await expect(bryn).toBeHidden();
  await page.getByRole('radio', { name: 'Only the players I tick' }).check();
  await bryn.check();
  await page.getByRole('button', { name: 'Save who can see it' }).click();
  await expect(page.getByText('Only Bryn Ashvale can now see The Gilded Gull’s pack, under Party.')).toBeVisible();

  const quartermaster = await openPage();
  await signIn(quartermaster, 'bryn');
  await quartermaster.getByRole('link', { name: 'Party', exact: true }).click();
  await expect(quartermaster.getByRole('heading', { name: 'The Gilded Gull’s Pack' })).toBeVisible();
  await expect(quartermaster.getByRole('heading', { name: 'Tamsin Reed’s Pack' })).toBeVisible();

  const other = await openPage();
  await signIn(other, 'tamsin');
  await other.getByRole('link', { name: 'Party', exact: true }).click();
  await expect(other.getByRole('heading', { name: 'Bryn Ashvale’s Pack' })).toBeVisible();
  await expect(other.getByText('The Gilded Gull')).toHaveCount(0);
});
