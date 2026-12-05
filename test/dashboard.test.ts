import { beforeEach, describe, expect, it } from 'vitest';
import { requestSnippet } from '../src/views/dm/dashboard.js';
import { Browser, makeApp, setUpDm, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
});

function stats(page: string): Record<string, string> {
  return Object.fromEntries(
    [...page.matchAll(/<div class="stat-value">([\d,]+)<\/div><div class="muted">([^<]+)<\/div>/g)].map((m) => [m[2]!, m[1]!]),
  );
}

describe('the DM dashboard', () => {
  it('greets a new campaign with empty states', async () => {
    const page = await dm.get('/dm');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<p class="muted" style="margin:0">Sunken Crown</p>');
    expect(stats(page.text)).toEqual({ Adventurers: '0', 'Stores open': '0', 'Carts to review': '0', 'Party gold (gp)': '0' });
    expect(page.text).toContain('No adventurers yet.');
    expect(page.text).toContain('Nothing to review. The shops are quiet.');
    expect(page.text).toContain('No stores yet.');
    expect(page.text).not.toContain('party-purse-card');
    expect(page.text).not.toContain('id="sales-h"');
    expect(page.text).not.toContain('id="requests-h"');
  });

  it('is where a DM lands after signing in', async () => {
    const b = new Browser(t.app);
    const res = await b.post('/login', { username: 'dm', password: 'dungeon123' });
    expect((await b.follow(res)).headers.location).toBe('/dm');
  });

  it('shows the party, what’s waiting and the stores', async () => {
    await dm.get('/dm/party');
    await dm.post('/dm/party', { name: 'Bryn', class_label: 'Fighter 5', carry_capacity: '10', username: 'bryn', password: 'adventure' });
    await dm.post('/dm/party', { name: 'Sela' });
    const c = t.conn;
    await c.run("UPDATE characters SET coin_cp = 12345 WHERE name = 'Bryn'");
    await c.run("UPDATE characters SET coin_cp = 99 WHERE name = 'Sela'");
    await c.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Anvil', 6, 15, 500)");
    await c.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (1, 1, 1, '')");
    await c.run("INSERT INTO stores (campaign_id, name, is_open, created_at) VALUES (1, 'Smithy', 1, '2026-01-01 00:00:00'), (1, 'Apothecary', 0, '2026-01-01 00:00:00')");
    await c.run("INSERT INTO store_stock (store_id, item_id, price_cp, quantity) VALUES (1, 1, 500, 3)");
    await c.run("INSERT INTO carts (character_id, store_id, status, created_at, submitted_at) VALUES (1, 1, 'submitted', '2026-01-01 00:00:00', '2026-01-01 00:00:00')");
    await c.run("INSERT INTO cart_items (cart_id, item_id, quantity, unit_price_cp) VALUES (1, 1, 2, 500)");
    await c.run("INSERT INTO sales (character_id, item_id, quantity, asking_cp, created_at) VALUES (1, 1, 1, 250, '2026-01-01 00:00:00')");
    for (let i = 0; i < 7; i++) {
      await c.run("INSERT INTO requests (character_id, body, created_at) VALUES (2, ?, '2026-01-01 00:00:00')", [`Could we\n   find a ship? #${i}`]);
    }

    const page = await dm.get('/dm');
    expect(stats(page.text)).toEqual({ Adventurers: '2', 'Stores open': '1', 'Carts to review': '1', 'Party gold (gp)': '124' });
    // Bryn's card: login, coin, an over-full meter.
    expect(page.text).toContain('Login: bryn');
    expect(page.text).toContain('<span><strong class="gp">123</strong> gp</span>');
    expect(page.text).toContain('<span>15 lb / 10 lb</span>');
    expect(page.text).toContain('<div class="meter over" role="img" aria-label="100% of carrying capacity">');
    expect(page.text).toContain('No login yet');
    // What's waiting.
    expect(page.text).toMatch(/Smithy · 2 items · [^<]+<\/span>\s*<\/span>\s*<span class="price">10 gp<\/span>/);
    expect(page.text).toMatch(/1 × Anvil · [^<]+<\/span>\s*<\/span>\s*<span class="price">2 gp 5 sp<\/span>/);
    expect(page.text.match(/request-snippet">Could we find a ship\? #\d/g)).toHaveLength(5);
    expect(page.text).toContain('and 2 more →');
    // The stores, A–Z.
    expect(page.text.indexOf('>Apothecary</a>')).toBeLessThan(page.text.indexOf('>Smithy</a>'));
    expect(page.text).toContain('1 items for sale'); // shelf lines, not units, and always "items", as in PHP
    expect(page.text).toContain('<span class="status status-hidden">Hidden</span>');
  });

  it('shows the party purse while the campaign shares one, and no coin on the cards', async () => {
    await dm.get('/dm/party');
    await dm.post('/dm/party', { name: 'Bryn' });
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 250075');
    const page = await dm.get('/dm');
    expect(page.text).toContain('id="party-purse-card"');
    expect(page.text).toContain('Shared by everyone');
    expect(page.text).toContain('<span><strong class="gp">2,500</strong> gp</span>');
    expect(page.text).toContain('0 stacks in the stash');
    expect(stats(page.text)['Party gold (gp)']).toBe('2,500');
  });

  it('keeps the purse card while the stash still holds something after sharing stops', async () => {
    await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Anvil', 6, 15, 500)");
    await t.conn.run("INSERT INTO party_items (campaign_id, item_id, quantity, notes) VALUES (1, 1, 1, '')");
    const page = await dm.get('/dm');
    expect(page.text).toContain('No longer shared');
    expect(page.text).toContain('1 stack in the stash');
  });

  it('only shows this campaign', async () => {
    await dm.get('/dm/party');
    await dm.post('/dm/party', { name: 'Bryn' });
    await dm.post('/dm/campaigns', { name: 'Second' });
    const page = await dm.get('/dm');
    expect(page.text).toContain('<p class="muted" style="margin:0">Second</p>');
    expect(stats(page.text).Adventurers).toBe('0');
  });
});

describe('requestSnippet', () => {
  it('puts a request on one line, cut to 90 characters with the ellipsis', () => {
    expect(requestSnippet('a\n\tb')).toBe('a b');
    expect(requestSnippet('x'.repeat(90))).toBe('x'.repeat(90));
    expect(requestSnippet('é'.repeat(91))).toBe('é'.repeat(89) + '…');
  });
});
