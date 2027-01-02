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
    expect(party.text).toContain('Your DM hasn’t shown you anyone else’s pack in this campaign.');
    const campaigns = (await dm.get('/dm/campaigns')).text;
    expect(campaigns).toContain('<input type="checkbox" id="packs-open-1" name="open" value="1"> Players see each other’s packs</label>');
  });

  it('shows the other players’ packs, read-only, once the DM allows it', async () => {
    expect(await openPacks(true)).toContain('Sunken Crown’s players can now see each other’s packs, under Party.');
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 1')).toBe(1);
    expect((await dm.get('/dm/campaigns')).text).toContain('id="packs-open-1" name="open" value="1" checked>');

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

  it('saves the checkbox in place for htmx', async () => {
    await dm.get('/dm/campaigns');
    let res = await hxPost(dm, '/dm/campaigns/1/packs', { open: '1' });
    expect(res.status).toBe(200);
    expect(res.text).toContain('id="packs-open-1" name="open" value="1" checked>');
    expect(res.text).not.toContain('<html');
    expect(toastsOf(res)).toEqual([{ message: 'Sunken Crown’s players can now see each other’s packs, under Party.', kind: 'ok' }]);
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 1')).toBe(1);

    // A cleared checkbox sends nothing for open.
    res = await hxPost(dm, '/dm/campaigns/1/packs', {});
    expect(res.text).toContain('id="packs-open-1" name="open" value="1">');
    expect(await t.conn.val('SELECT packs_open FROM campaigns WHERE id = 1')).toBe(0);
    // Nothing waits to show as a flash on the next page.
    expect(toasts((await dm.get('/dm/campaigns')).text)).toEqual([]);
  });

  it('stops when the DM keeps packs private again', async () => {
    await openPacks(true);
    expect(await openPacks(false)).toContain('Sunken Crown’s players now see only their own packs, and any you’ve shown them one by one.');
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

describe('picking who sees one character’s pack', () => {
  let hob: number;
  let brynId: number;
  let tam: Browser;

  /** Save who sees a character's pack, returning the messages shown after. */
  async function show(id: number, access: string, viewers: number[] = []): Promise<string[]> {
    const res = await dm.post(`/dm/inventory/${id}/viewers`, { access, 'viewers[]': viewers });
    expect(res.headers.location).toBe(`/dm/inventory/${id}`);
    return toasts((await dm.follow(res)).text);
  }

  beforeEach(async () => {
    const idOf = async (name: string) => Number(await t.conn.val('SELECT id FROM characters WHERE name = ?', [name]));
    hob = await idOf('Old Hob');
    brynId = await idOf('Bryn');
    const sail = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Spare Sail', 5, 20, 500)")).insertId;
    await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 1)', [hob, sail]);
    tam = new Browser(t.app);
    await tam.post('/login', { username: 'tamsin', password: 'adventure' });
  });

  it('shows a character without a login to the ticked player only, beside the packs everyone sees', async () => {
    await openPacks(true);
    expect(await show(hob, 'chosen', [brynId])).toEqual(['Only Bryn can now see Old Hob’s pack, under Party.']);
    const seen = (await bryn.get('/party')).text;
    expect(seen).toContain('Spare Sail');
    expect(seen).toContain('Tamsin’s Pack');
    const other = (await tam.get('/party')).text;
    expect(other).toContain('Bryn’s Pack');
    expect(other).not.toContain('Old Hob');
    expect(other).not.toContain('Spare Sail');
    // The DM's page shows it as saved.
    const page = (await dm.get(`/dm/inventory/${hob}`)).text;
    expect(page).toContain('Who can see this pack: <strong>Bryn</strong>');
    expect(page).toContain(`name="viewers[]" value="${brynId}" checked> Bryn`);
    expect(page).toContain(`name="viewers[]" value="${tamsin}"> Tamsin`);
  });

  it('works while the campaign keeps packs private, giving only those players a Party page', async () => {
    await show(hob, 'chosen', [brynId]);
    expect((await bryn.get('/pack')).text).toContain('href="/party"');
    const seen = await bryn.get('/party');
    expect(seen.text).toContain('Spare Sail');
    expect(seen.text).not.toContain('Tamsin');
    expect((await tam.get('/pack')).text).not.toContain('href="/party"');
    expect((await tam.get('/party')).status).toBe(404);
  });

  it('keeps one player’s pack private while the rest are open', async () => {
    await openPacks(true);
    expect(await show(tamsin, 'chosen')).toEqual(['Saved. Nobody is ticked, so no other player sees Tamsin’s pack.']);
    const page = await bryn.get('/party');
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('Tamsin');
    expect(page.text).not.toContain('Ruby');
  });

  it('shows a pack to every player, those who join later too, and goes back to the campaign’s setting', async () => {
    await show(hob, 'everyone');
    await addPlayer('Cora', 'cora');
    const cora = new Browser(t.app);
    await cora.post('/login', { username: 'cora', password: 'adventure' });
    for (const player of [bryn, tam, cora]) expect((await player.get('/party')).text).toContain('Spare Sail');
    await show(hob, 'campaign', [brynId]);
    expect((await bryn.get('/party')).status).toBe(404);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM pack_viewers'))).toBe(0);
  });

  it('only takes players in this campaign, and not the pack’s own', async () => {
    await t.conn.run("INSERT INTO campaigns (owner_user_id, name, ruleset, created_at) VALUES (NULL, 'Elsewhere', '5e', '2026-01-01 00:00:00')");
    const vex = (await t.conn.run("INSERT INTO characters (campaign_id, name, created_at) VALUES (2, 'Vex', '2026-01-01 00:00:00')")).insertId;
    await show(tamsin, 'chosen', [tamsin, hob, vex, 999, brynId]);
    expect(await t.conn.all('SELECT character_id, viewer_id FROM pack_viewers')).toEqual([{ character_id: tamsin, viewer_id: brynId }]);
    expect((await dm.post(`/dm/inventory/${vex}/viewers`, { access: 'everyone' })).status).toBe(404);
    expect(await t.conn.val('SELECT pack_access FROM characters WHERE id = ?', [vex])).toBe('campaign');
  });

  it('refuses a setting it doesn’t know, and players', async () => {
    expect(await show(hob, 'nonsense')).toContain('Pick who can see this pack.');
    await bryn.get('/pack');
    await bryn.post(`/dm/inventory/${hob}/viewers`, { access: 'everyone' });
    expect(await t.conn.val('SELECT pack_access FROM characters WHERE id = ?', [hob])).toBe('campaign');
  });

  it('forgets a viewer who leaves the party', async () => {
    await show(hob, 'chosen', [brynId]);
    await dm.post(`/dm/party/${brynId}/delete`);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM pack_viewers'))).toBe(0);
    expect((await tam.get('/party')).status).toBe(404);
  });
});
