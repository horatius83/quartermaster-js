import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
});

async function addCharacter(name: string, coinCp: number, campaignId = 1): Promise<number> {
  const { insertId } = await t.conn.run("INSERT INTO characters (campaign_id, name, coin_cp, created_at) VALUES (?, ?, ?, '2026-01-01 00:00:00')", [
    campaignId,
    name,
    coinCp,
  ]);
  return insertId;
}

async function flashAfter(res: Awaited<ReturnType<Browser['post']>>): Promise<string[]> {
  return toasts((await dm.follow(res)).text);
}

describe('campaigns', () => {
  it('starts a campaign and switches to it', async () => {
    const res = await dm.post('/dm/campaigns', { name: 'Ironhold', ruleset: 'pf1e' });
    expect(res.headers.location).toBe('/dm/party');
    expect(await t.conn.one("SELECT ruleset, owner_user_id FROM campaigns WHERE name = 'Ironhold'")).toEqual({ ruleset: 'pf1e', owner_user_id: 1 });
    const page = await dm.get('/dm/campaigns');
    expect(page.text).toMatch(/value="Ironhold"[^]*Running now/);
    // Two campaigns: the sidebar offers a menu instead of the name.
    expect(page.text).toContain('id="campaign-switch"');
    expect(page.text).toContain('Pathfinder 1e');
  });

  it('wants a name', async () => {
    const res = await dm.post('/dm/campaigns', { name: '   ' });
    expect(await flashAfter(res)).toContain('Give the campaign a name.');
  });

  it('renames a campaign', async () => {
    const res = await dm.post('/dm/campaigns/1', { name: 'The Drowned Crown' });
    expect(await flashAfter(res)).toContain('Renamed Sunken Crown to The Drowned Crown.');
  });

  it('only shows a DM their own campaigns', async () => {
    await t.conn.run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('other', 'x', 'dm', '2026-01-01 00:00:00')");
    await t.conn.run("INSERT INTO campaigns (owner_user_id, name, ruleset, created_at) VALUES (2, 'Not Yours', '5e', '2026-01-01 00:00:00')");
    expect((await dm.get('/dm/campaigns')).text).not.toContain('Not Yours');
    expect((await dm.post('/dm/campaigns/2', { name: 'Mine now' })).status).toBe(404);
    expect((await dm.post('/dm/campaigns/switch', { campaign_id: '2' })).status).toBe(404);
  });

  it('switches campaigns and goes to the dashboard', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' });
    const res = await dm.post('/dm/campaigns/switch', { campaign_id: '1' });
    expect(res.headers.location).toBe('/dm');
    const page = await dm.get('/dm/campaigns');
    expect(page.text).toMatch(/value="Sunken Crown"[^]*Running now/);
  });

  it('only deletes an empty campaign that is not your last', async () => {
    let res = await dm.post('/dm/campaigns/1/delete');
    expect(await flashAfter(res)).toContain('This is your only campaign, so it stays.');

    await dm.post('/dm/campaigns', { name: 'Second' });
    await addCharacter('Bryn', 0, 2);
    res = await dm.post('/dm/campaigns/2/delete');
    expect(await flashAfter(res)).toContain('Remove Second’s characters, stores, party stash and loot before deleting it.');

    await t.conn.run('DELETE FROM characters');
    res = await dm.post('/dm/campaigns/2/delete');
    expect(await flashAfter(res)).toContain('Deleted Second.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaigns'))).toBe(1);
  });

  it('sends a DM with no campaign to Campaigns to start one', async () => {
    await t.conn.run('DELETE FROM campaigns');
    const res = await dm.post('/dm/campaigns/1', { name: 'x' });
    expect(res.headers.location).toBe('/dm/campaigns');
    const page = await dm.follow(res);
    expect(toasts(page.text)).toContain('Start a campaign first: give it a name and pick the system it plays.');
    expect(page.text).toContain('No campaigns yet.');
  });
});

describe('setting an older campaign’s system', () => {
  beforeEach(async () => {
    await t.conn.run('UPDATE campaigns SET ruleset_open = 1');
  });

  it('copies the items the campaign uses into the new system, once', async () => {
    const charId = await addCharacter('Bryn', 0);
    const { insertId: rope } = await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Rope', 1, 10, 100)");
    await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Unused', 1, 1, 1)");
    await t.conn.run("INSERT INTO item_tags (item_id, tag) VALUES (?, 'gear')", [rope]);
    await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 2)', [charId, rope]);
    await t.conn.run('INSERT INTO pack_pins (character_id, item_id) VALUES (?, ?)', [charId, rope]);

    expect((await dm.get('/dm/campaigns')).text).toContain('Set your older campaigns’ systems.');
    const res = await dm.post('/dm/campaigns/1/ruleset', { ruleset: '3.5e' });
    expect(await flashAfter(res)).toContain(
      'Sunken Crown now plays 3.5e, and that’s now fixed. Its packs and stores moved to 3.5e items, and 1 item was copied into the 3.5e catalog.',
    );
    const copy = await t.conn.one("SELECT id, weight, price_cp FROM items WHERE ruleset = '3.5e' AND name = 'Rope'");
    expect(copy).toMatchObject({ weight: 10, price_cp: 100 });
    expect(await t.conn.val('SELECT item_id FROM inventory')).toBe(copy!.id);
    // Pins follow their items.
    expect(await t.conn.val('SELECT item_id FROM pack_pins')).toBe(copy!.id);
    expect(await t.conn.val('SELECT tag FROM item_tags WHERE item_id = ?', [copy!.id])).toBe('gear');
    expect(await t.conn.val("SELECT COUNT(*) FROM items WHERE ruleset = '3.5e' AND name = 'Unused'")).toBe(0);

    const again = await dm.post('/dm/campaigns/1/ruleset', { ruleset: '5e' });
    expect(await flashAfter(again)).toContain('Sunken Crown’s system is already set, and can’t be changed.');
  });

  it('refuses a system that is not on the list', async () => {
    const res = await dm.post('/dm/campaigns/1/ruleset', { ruleset: 'gurps' });
    expect(await flashAfter(res)).toContain('Pick one of the systems in the list.');
  });
});

describe('the party purse', () => {
  it('pools everyone’s coin, then splits it back with the odd coppers to the first in name order', async () => {
    const bryn = await addCharacter('Bryn', 1000);
    const tamsin = await addCharacter('Tamsin', 251);
    const anya = await addCharacter('Anya', 0);

    let res = await dm.post('/dm/campaigns/1/purse', { shared: '1' });
    expect(await flashAfter(res)).toContain(
      'Sunken Crown’s party now shares one purse, holding 12 gp 5 sp 1 cp. Players can put items in the party stash from their packs.',
    );
    expect(await t.conn.one('SELECT shared_purse, purse_cp FROM campaigns')).toEqual({ shared_purse: 1, purse_cp: 1251 });
    expect((await t.conn.all('SELECT coin_cp FROM characters ORDER BY id')).map((r) => r.coin_cp)).toEqual([0, 0, 0]);

    res = await dm.post('/dm/campaigns/1/purse', { shared: '0' });
    expect(await flashAfter(res)).toContain(
      'Sunken Crown’s party has purses of their own again: 12 gp 5 sp 1 cp was split between them. Anything left in the party stash waits there for you to hand out.',
    );
    // 1251 cp three ways is 417 each, with nothing over.
    const coin = Object.fromEntries((await t.conn.all('SELECT id, coin_cp FROM characters')).map((r) => [r.id, r.coin_cp]));
    expect(coin).toEqual({ [bryn]: 417, [tamsin]: 417, [anya]: 417 });

    // Pack history: one entry on each side of every move.
    const log = await t.conn.all('SELECT character_name, party, action, coin_cp, detail FROM inventory_log ORDER BY id');
    expect(log).toContainEqual({ character_name: 'Bryn', party: 0, action: 'move_out', coin_cp: -1000, detail: 'To the party purse' });
    expect(log).toContainEqual({ character_name: '', party: 1, action: 'move_in', coin_cp: 1000, detail: 'From Bryn' });
    expect(log).toContainEqual({ character_name: 'Anya', party: 0, action: 'move_in', coin_cp: 417, detail: 'Their share of the party purse' });
    expect(log.filter((l) => l.action === 'move_out' && l.party === 0)).toHaveLength(2); // Anya had nothing to pool
  });

  it('gives the odd coppers to the first characters in name order', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 5');
    await addCharacter('Wren', 0);
    await addCharacter('Bryn', 0);
    await addCharacter('Oskar', 0);
    await dm.post('/dm/campaigns/1/purse', { shared: '0' });
    const coin = Object.fromEntries((await t.conn.all('SELECT name, coin_cp FROM characters')).map((r) => [r.name, r.coin_cp]));
    expect(coin).toEqual({ Bryn: 2, Oskar: 2, Wren: 1 });
  });

  it('won’t stop sharing coin with nobody to share it', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 500');
    const res = await dm.post('/dm/campaigns/1/purse', { shared: '0' });
    expect(await flashAfter(res)).toContain('There’s nobody in the party to split the purse’s 5 gp between.');
    expect(await t.conn.one('SELECT shared_purse, purse_cp FROM campaigns')).toEqual({ shared_purse: 1, purse_cp: 500 });
  });

  it('says when the purse is already shared', async () => {
    await dm.post('/dm/campaigns/1/purse', { shared: '1' });
    const res = await dm.post('/dm/campaigns/1/purse', { shared: '1' });
    expect(await flashAfter(res)).toContain('Sunken Crown already shares a party purse.');
  });
});

describe('the layout', () => {
  it('shows a player their purse and badges', async () => {
    await t.conn.run("INSERT INTO users (username, password_hash, role, created_at) VALUES ('bryn', ?, 'player', '2026-01-01 00:00:00')", [
      (await t.conn.val("SELECT password_hash FROM users WHERE username = 'dm'"))!,
    ]);
    await t.conn.run("INSERT INTO characters (campaign_id, user_id, name, coin_cp, created_at) VALUES (1, 2, 'Bryn', 1234, '2026-01-01 00:00:00')");
    const b = new Browser(t.app);
    await b.post('/login', { username: 'bryn', password: 'dungeon123' });
    // The shop page, with no stores open to them yet, draws the player's top bar.
    const page = await b.get('/shop');
    expect(page.text).toContain('aria-label="Purse: 12 gp 3 sp 4 cp"');
    expect(page.text).toContain('id="offer-badge" class="badge badge-empty"');
    expect(page.text).not.toContain('Cart review');
  });

  it('shows the DM their sidebar, and the admin link until an admin exists', async () => {
    const page = await dm.get('/dm/campaigns');
    expect(page.text).toContain('Cart review');
    expect(page.text).toContain('Create the admin account');
    expect(page.text).toContain('<p class="campaign-name">Sunken Crown</p>');
  });
});
