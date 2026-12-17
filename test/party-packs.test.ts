import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: Browser;
let tamsin: number;

async function addPlayer(name: string, username: string): Promise<number> {
  await dm.post('/dm/party', { name, username, password: 'adventure' });
  return Number(await t.conn.val('SELECT id FROM characters WHERE name = ?', [name]));
}

async function openPacks(open: boolean): Promise<string[]> {
  const res = await dm.post('/dm/campaigns/1/packs', { open: open ? '1' : '0' });
  expect(res.headers.location).toBe('/dm/campaigns');
  return toasts((await dm.follow(res)).text);
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await addPlayer('Bryn', 'bryn');
  tamsin = await addPlayer('Tamsin', 'tamsin');
  await t.conn.run("INSERT INTO characters (campaign_id, name, created_at) VALUES (1, 'Old Hob', '2026-01-01 00:00:00')"); // an NPC
  await t.conn.run("UPDATE characters SET class_label = 'Wizard 4', coin_cp = 999, carry_capacity = 1 WHERE id = ?", [tamsin]);
  const ruby = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp, description) VALUES ('5e', 'Ruby', 8, 0.5, 5000, 'Red.')")).insertId;
  await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 3, 'cut')", [tamsin, ruby]);
  bryn = new Browser(t.app);
  await bryn.post('/login', { username: 'bryn', password: 'adventure' });
});

describe('seeing the party’s packs', () => {
  it('is off until the DM turns it on', async () => {
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 1')).toBe(0);
    const pack = await bryn.get('/pack');
    expect(pack.text).not.toContain('href="/party"');
    const party = await bryn.get('/party');
    expect(party.status).toBe(404);
    expect(party.text).toContain('Your DM keeps each pack to its own player in this campaign.');
    const campaigns = (await dm.get('/dm/campaigns')).text;
    expect(campaigns).toContain('id="packs-switch-1" type="submit" role="switch" aria-checked="false"');
    expect(campaigns).toContain('Party sees packs <span aria-hidden="true">· Off</span>');
  });

  it('shows the other players’ packs, read-only, once the DM allows it', async () => {
    expect(await openPacks(true)).toContain('Sunken Crown’s players can now see each other’s packs, under Party.');
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 1')).toBe(1);
    expect((await dm.get('/dm/campaigns')).text).toContain('Party sees packs <span aria-hidden="true">· On</span>');

    expect((await bryn.get('/pack')).text).toContain('href="/party"');
    const page = await bryn.get('/party');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Tamsin’s Pack');
    expect(page.text).toContain('Wizard 4');
    expect(page.text).toContain('Ruby');
    expect(page.text).toContain('cut');
    expect(page.text).toContain('Carrying <strong style="color:var(--ink)">1.5 lb</strong> of 1 lb');
    expect(page.text).toContain('Encumbered');
    // Not their own pack, nor an NPC's, and no coin or buttons that change anything.
    expect(page.text).not.toContain('Bryn’s Pack');
    expect(page.text).not.toContain('Old Hob');
    expect(page.text).not.toContain('9 gp');
    expect(page.text).not.toContain('/give');
    expect(page.text).not.toContain('/sell');
  });

  it('puts each item under the pack it is in', async () => {
    await openPacks(true);
    const cora = await addPlayer('Cora', 'cora');
    const rope = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Silk Rope', 5, 5, 1000)")).insertId;
    const lamp = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Brass Lamp', 5, 1, 50)")).insertId;
    await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 2)', [cora, rope]);
    const brynId = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
    await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 1)', [brynId, lamp]);
    const page = (await bryn.get('/party')).text;
    const coraPack = page.slice(page.indexOf('Cora’s Pack'), page.indexOf('Tamsin’s Pack'));
    const tamsinPack = page.slice(page.indexOf('Tamsin’s Pack'));
    expect(coraPack).toContain('Silk Rope');
    expect(coraPack).not.toContain('Ruby');
    expect(coraPack).toContain('Carrying <strong style="color:var(--ink)">10 lb</strong>');
    expect(tamsinPack).toContain('Ruby');
    expect(tamsinPack).not.toContain('Silk Rope');
    expect(page).not.toContain('Brass Lamp'); // Bryn's own
  });

  it('flips the switch in place for htmx', async () => {
    await dm.get('/dm/campaigns');
    let res = await hxPost(dm, '/dm/campaigns/1/packs', { open: '1' });
    expect(res.status).toBe(200);
    expect(res.text).toContain('aria-checked="true"');
    expect(res.text).toContain('id="packs-switch-1"');
    expect(res.text).toContain('<input type="hidden" name="open" value="0">');
    expect(res.text).not.toContain('<html');
    expect(toastsOf(res)).toEqual([{ message: 'Sunken Crown’s players can now see each other’s packs, under Party.', kind: 'ok' }]);
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 1')).toBe(1);

    res = await hxPost(dm, '/dm/campaigns/1/packs', { open: '0' });
    expect(res.text).toContain('aria-checked="false"');
    expect(res.text).toContain('<input type="hidden" name="open" value="1">');
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 1')).toBe(0);
    // Nothing waits to show as a flash on the next page.
    expect(toasts((await dm.get('/dm/campaigns')).text)).toEqual([]);
  });

  it('stops when the DM keeps packs private again', async () => {
    await openPacks(true);
    expect(await openPacks(false)).toContain('Sunken Crown’s players now see only their own packs.');
    expect((await bryn.get('/party')).status).toBe(404);
    expect((await bryn.get('/pack')).text).not.toContain('href="/party"');
  });

  it('only shows the campaign the player is playing', async () => {
    await openPacks(true);
    await dm.post('/dm/campaigns', { name: 'Ironhold', ruleset: '5e' });
    const other = Number(await t.conn.val("SELECT id FROM campaigns WHERE name = 'Ironhold'"));
    await dm.post('/dm/party', { name: 'Vex', username: 'vex', password: 'adventure' });
    expect(await t.conn.val("SELECT campaign_id FROM characters WHERE name = 'Vex'")).toBe(other);
    const page = await bryn.get('/party');
    expect(page.text).toContain('Tamsin’s Pack');
    expect(page.text).not.toContain('Vex');
  });

  it('leaves another DM’s campaign alone', async () => {
    await t.conn.run("INSERT INTO campaigns (owner_user_id, name, ruleset, created_at) VALUES (NULL, 'Elsewhere', '5e', '2026-01-01 00:00:00')");
    const res = await dm.post('/dm/campaigns/2/packs', { open: '1' });
    expect(res.status).toBe(404);
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 2')).toBe(0);
  });
});
