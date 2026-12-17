import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;
let sela: number;
let tam: number;
let sword: number;
let potion: number;

/** Post a plain form from `who`'s page and follow the redirect, returning where it went and the toasts there. */
async function postAndFollow(who: Browser, path: string, form: Record<string, unknown> = {}): Promise<{ to: string; toasts: string[]; text: string }> {
  const res = await who.post(path, form);
  const to = res.headers.location ?? res.headers['hx-redirect'];
  expect(to, `${path} answered ${res.status}`).toBeDefined();
  const page = await who.follow(res);
  return { to: to!, toasts: toasts(page.text), text: page.text };
}

/** A haul made straight in the database, with `items` as [item id, quantity] stacks. */
async function haul(name: string, coin: number, items: [number, number][] = [], status = 'draft'): Promise<number> {
  const id = (await t.conn.run("INSERT INTO loot (campaign_id, name, coin_cp, status, created_at) VALUES (1, ?, ?, ?, '2026-12-01 00:00:00')", [name, coin, status]))
    .insertId;
  for (const [item, qty] of items) {
    await t.conn.run("INSERT INTO loot_items (loot_id, item_id, quantity, notes) VALUES (?, ?, ?, '')", [id, item, qty]);
  }
  return id;
}

async function lineId(lootId: number, item: number): Promise<number> {
  return Number(await t.conn.val('SELECT id FROM loot_items WHERE loot_id = ? AND item_id = ?', [lootId, item]));
}

async function signIn(username: string): Promise<Browser> {
  const b = new Browser(t.app);
  await b.post('/login', { username, password: 'adventure' });
  await b.get('/loot');
  return b;
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
  await dm.post('/dm/party', { name: 'Sela', username: 'sela', password: 'adventure' });
  await dm.post('/dm/party', { name: 'Tam' }); // an NPC, with no login
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  sela = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Sela'"));
  tam = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Tam'"));
  sword = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Flame Tongue', 7, 3, 500000)")).insertId;
  potion = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Potion of Healing', 4, 0.5, 5000)")).insertId;
  await dm.get('/dm/loot');
});

describe('making a haul', () => {
  it('lists hauls and the loot box, and links Loot in the sidebar', async () => {
    const page = await dm.get('/dm/loot');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h1 class="page-title">Loot</h1>');
    expect(page.text).toContain('<a class="nav-link" href="/dm/loot" aria-current="page">Loot');
    expect(page.text).toContain('Nothing waiting. Start a haul above.');
    expect(page.text).toContain('The loot box is empty.');
  });

  it('starts a haul with its coin, and refuses one without a name or with coin it can’t read', async () => {
    let r = await postAndFollow(dm, '/dm/loot', { name: '', coin: '' });
    expect(r.toasts).toEqual(['Give the haul a name, like “The ogre’s chest”.']);
    r = await postAndFollow(dm, '/dm/loot', { name: 'Ogre chest', coin: 'lots' });
    expect(r.toasts).toEqual(['Write the coin like “120 gp” or “3 gp 5 sp”, or leave it blank.']);
    expect(r.text).toContain('value="Ogre chest"'); // kept for retyping
    r = await postAndFollow(dm, '/dm/loot', { name: 'Ogre chest', coin: '120 gp 5 sp' });
    const id = Number(await t.conn.val('SELECT id FROM loot'));
    expect(r.to).toBe(`/dm/loot/${id}`);
    expect(r.toasts).toEqual(['Started Ogre chest. Add what the party found, then hand it out.']);
    expect(await t.conn.one('SELECT name, coin_cp, status FROM loot')).toEqual({ name: 'Ogre chest', coin_cp: 12050, status: 'draft' });
    expect(r.text).toContain('Add an item');
    expect(r.text).toContain('Give everything to them');
    expect(r.text).toContain('Split the 120 gp 5 sp evenly between');
  });

  it('adds items, stacking the same thing, and adds new ones to the catalog', async () => {
    const id = await haul('Ogre chest', 0);
    await dm.get(`/dm/loot/${id}`);
    let res = await hxPost(dm, `/dm/loot/${id}/add`, { item: 'potion of healing', quantity: '2' });
    expect(res.headers['hx-redirect']).toBe(`/dm/loot/${id}`);
    await hxPost(dm, `/dm/loot/${id}/add`, { item: 'Potion of Healing', quantity: '1' });
    res = await hxPost(dm, `/dm/loot/${id}/add`, { item: 'Ogre tooth', category_id: '8', price: '2 sp' });
    const page = await dm.follow(res);
    expect(toasts(page.text)).toContain('Added 1 × Ogre tooth to Ogre chest.');
    expect(await t.conn.all('SELECT i.name, li.quantity FROM loot_items li JOIN items i ON i.id = li.item_id ORDER BY i.name')).toEqual([
      { name: 'Ogre tooth', quantity: 1 },
      { name: 'Potion of Healing', quantity: 3 },
    ]);
  });

  it('only targets elements that are on the page, or htmx wouldn’t send the form', async () => {
    for (const status of ['draft', 'open']) {
      const id = await haul('Ogre chest', 0, [[potion, 1]], status);
      const { text } = await dm.get(`/dm/loot/${id}`);
      expect(text).toContain(`hx-post="/dm/loot/${id}/add"`);
      const targets = [...text.matchAll(/hx-target="#([^"]+)"/g)].map((m) => m[1]!);
      expect(targets.filter((target) => !text.includes(`id="${target}"`))).toEqual([]);
    }
  });

  it('renames a draft and changes its coin, takes items out, and throws it away', async () => {
    const id = await haul('Chest', 100, [[potion, 2]]);
    await dm.get(`/dm/loot/${id}`);
    let r = await postAndFollow(dm, `/dm/loot/${id}`, { name: 'Ogre chest', coin: '3 gp' });
    expect(r.toasts).toEqual(['Saved Ogre chest: 3 gp.']);
    r = await postAndFollow(dm, `/dm/loot-items/${await lineId(id, potion)}/delete`);
    expect(r.toasts).toEqual(['Took the Potion of Healing out of the haul.']);
    r = await postAndFollow(dm, `/dm/loot/${id}/delete`);
    expect(r.to).toBe('/dm/loot');
    expect(r.toasts).toEqual(['Threw away Ogre chest.']);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM loot'))).toBe(0);
  });

  it('keeps a draft’s new name and coin when the coin can’t be read', async () => {
    const id = await haul('Chest', 100);
    await dm.get(`/dm/loot/${id}`);
    const r = await postAndFollow(dm, `/dm/loot/${id}`, { name: 'Ogre chest', coin: 'lots' });
    expect(r.toasts).toEqual(['Write the coin like “120 gp” or “3 gp 5 sp”, or leave it blank.']);
    expect(r.text).toContain('value="Ogre chest"');
    expect(r.text).toContain('value="lots"');
    expect(await t.conn.val('SELECT name FROM loot')).toBe('Chest');
  });

  it('keeps another campaign’s hauls out of reach', async () => {
    await t.conn.run("INSERT INTO campaigns (owner_user_id, name, created_at) VALUES (1, 'Other', '2026-01-01')");
    const other = (await t.conn.run("INSERT INTO loot (campaign_id, name, created_at) VALUES (2, 'Theirs', '2026-01-01')")).insertId;
    expect((await dm.get(`/dm/loot/${other}`)).text).toContain('There’s no such loot.');
  });
});

describe('handing out a haul', () => {
  it('gives it all to one character: coin, items and history', async () => {
    const id = await haul('Ogre chest', 1000, [
      [sword, 1],
      [potion, 2],
    ]);
    await dm.get(`/dm/loot/${id}`);
    const r = await postAndFollow(dm, `/dm/loot/${id}/give-all`, { to: String(bryn) });
    expect(r.toasts).toEqual(['Gave all of Ogre chest to Bryn.']);
    expect(Number(await t.conn.val('SELECT coin_cp FROM characters WHERE id = ?', [bryn]))).toBe(1000);
    expect(await t.conn.all('SELECT item_id, quantity FROM inventory WHERE character_id = ? ORDER BY item_id', [bryn])).toEqual([
      { item_id: sword, quantity: 1 },
      { item_id: potion, quantity: 2 },
    ]);
    expect(await t.conn.one('SELECT status, coin_detail FROM loot')).toEqual({ status: 'done', coin_detail: 'Bryn 10 gp' });
    expect(await t.conn.all("SELECT character_name, item_name, quantity, coin_cp, detail FROM inventory_log WHERE action = 'loot' ORDER BY id")).toEqual([
      { character_name: 'Bryn', item_name: '', quantity: 0, coin_cp: 1000, detail: 'From Ogre chest' },
      { character_name: 'Bryn', item_name: 'Flame Tongue', quantity: 1, coin_cp: 0, detail: 'From Ogre chest' },
      { character_name: 'Bryn', item_name: 'Potion of Healing', quantity: 2, coin_cp: 0, detail: 'From Ogre chest' },
    ]);
    expect(r.text).toContain('Handed out');
    expect((await dm.get('/dm/history')).text).toContain('Loot');
    // Done: nothing more can be done with it.
    const again = await postAndFollow(dm, `/dm/loot/${id}/give-all`, { to: String(sela) });
    expect(again.toasts).toEqual(['Ogre chest has all been handed out.']);
  });

  it('puts the coin in the party purse while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 50');
    const id = await haul('Ogre chest', 1000);
    await dm.get(`/dm/loot/${id}`);
    const r = await postAndFollow(dm, `/dm/loot/${id}/give-all`, { to: String(bryn) });
    expect(r.text).toContain('· 10 gp went to the party purse');
    expect(Number(await t.conn.val('SELECT purse_cp FROM campaigns'))).toBe(1050);
    expect(Number(await t.conn.val('SELECT coin_cp FROM characters WHERE id = ?', [bryn]))).toBe(0);
    expect(await t.conn.one("SELECT party, coin_cp FROM inventory_log WHERE action = 'loot'")).toEqual({ party: 1, coin_cp: 1000 });
  });

  it('splits the coin evenly between those ticked, odd coppers first in name order, and opens the items', async () => {
    const id = await haul('Ogre chest', 1001, [[sword, 1]]);
    await dm.get(`/dm/loot/${id}`);
    const r = await postAndFollow(dm, `/dm/loot/${id}/share`, { 'share[]': [String(bryn), String(sela), String(tam)] });
    expect(r.toasts).toEqual(['Shared the coin: Bryn 3 gp 3 sp 4 cp, Sela 3 gp 3 sp 4 cp, Tam 3 gp 3 sp 3 cp. The party can claim Ogre chest’s items now.']);
    expect(await t.conn.all('SELECT name, coin_cp FROM characters ORDER BY name')).toEqual([
      { name: 'Bryn', coin_cp: 334 },
      { name: 'Sela', coin_cp: 334 },
      { name: 'Tam', coin_cp: 333 },
    ]);
    expect(await t.conn.val('SELECT status FROM loot')).toBe('open');
    expect(r.text).toContain('Waiting on Bryn, Sela'); // Tam has no login, so can't claim
  });

  it('shares the coin into the party purse while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    const id = await haul('Ogre chest', 1000, [[sword, 1]]);
    await dm.get(`/dm/loot/${id}`);
    const r = await postAndFollow(dm, `/dm/loot/${id}/share`, {});
    expect(r.toasts).toEqual(['Put the coin in the party purse. The party can claim Ogre chest’s items now.']);
    expect(Number(await t.conn.val('SELECT purse_cp FROM campaigns'))).toBe(1000);
    const player = await signIn('bryn');
    expect((await player.get('/loot')).text).toContain('Its 10 gp went to the party purse.');
  });

  it('refuses to add to a haul that’s all handed out, without adding the item to the catalog', async () => {
    const id = await haul('Ogre chest', 0, [], 'done');
    await dm.get(`/dm/loot/${id}`);
    const res = await hxPost(dm, `/dm/loot/${id}/add`, { item: 'Brand new thing' });
    expect(toasts((await dm.follow(res)).text)).toEqual(['Ogre chest has all been handed out.']);
    expect(await t.conn.val("SELECT 1 FROM items WHERE name = 'Brand new thing'")).toBeNull();
  });

  it('lists every haul still waiting, however many there are', async () => {
    for (let i = 1; i <= 52; i++) await haul(`Haul ${i}`, 0);
    const page = await dm.get('/dm/loot');
    expect(page.text.match(/class="card card-stack loot-card"/g)).toHaveLength(52);
  });

  it('refuses to split coin between nobody, and finishes a haul with no items at once', async () => {
    const id = await haul('Purse', 600);
    await dm.get(`/dm/loot/${id}`);
    let r = await postAndFollow(dm, `/dm/loot/${id}/share`, {});
    expect(r.toasts).toEqual(['Tick who shares the coin.']);
    r = await postAndFollow(dm, `/dm/loot/${id}/share`, { 'share[]': [String(bryn), String(sela)] });
    expect(r.toasts).toEqual(['Shared the coin: Bryn 3 gp, Sela 3 gp.']);
    expect(await t.conn.val('SELECT status FROM loot')).toBe('done');
  });
});

describe('claiming loot', () => {
  let id: number;
  let swordLine: number;
  let potionLine: number;
  let brynB: Browser;
  let selaB: Browser;

  beforeEach(async () => {
    id = await haul(
      'Ogre chest',
      0,
      [
        [sword, 1],
        [potion, 2],
      ],
      'open',
    );
    swordLine = await lineId(id, sword);
    potionLine = await lineId(id, potion);
    brynB = await signIn('bryn');
    selaB = await signIn('sela');
  });

  it('shows the player what’s up for grabs, with a badge until they’ve answered', async () => {
    const page = await brynB.get('/loot');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h2 id="haul-' + id + '" class="section-title">Ogre chest</h2>');
    expect(page.text).toMatch(/<span id="loot-badge" class="badge">2<span class="visually-hidden"> loot to claim<\/span><\/span>/);
    expect(page.text).toContain('Claim it');
    // A draft isn't shown to players.
    await haul('Secret', 0, [[sword, 1]]);
    expect((await brynB.get('/loot')).text).not.toContain('Secret');
  });

  it('claims, passes and takes back, showing rival claims', async () => {
    let r = await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice: 'claim' });
    expect(r.to).toBe('/loot');
    expect(r.toasts).toEqual(['You claimed the Flame Tongue.']);
    r = await postAndFollow(brynB, `/loot/items/${potionLine}`, { choice: 'pass' });
    expect(r.toasts).toEqual(['The Potion of Healing can go in the loot box, as far as you’re concerned.']);
    expect(r.text).toMatch(/<span id="loot-badge" class="badge badge-empty">/);
    await postAndFollow(selaB, `/loot/items/${swordLine}`, { choice: 'claim' });
    expect((await brynB.get('/loot')).text).toContain('Also wanted by Sela');
    r = await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice: 'none' });
    expect(r.toasts).toEqual(['Took back your say on the Flame Tongue.']);
    expect(await t.conn.all('SELECT character_id, choice FROM loot_claims ORDER BY character_id, loot_item_id')).toEqual([
      { character_id: bryn, choice: 'pass' },
      { character_id: sela, choice: 'claim' },
    ]);
  });

  it('refuses a choice that isn’t one, such as a name every object has', async () => {
    for (const choice of ['', 'maybe', 'toString']) {
      expect((await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice })).toasts).toEqual(['Pick whether you want it.']);
    }
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM loot_claims'))).toBe(0);
  });

  it('refuses claims on loot that’s settled or not shared out', async () => {
    await t.conn.run("UPDATE loot_items SET status = 'given' WHERE id = ?", [swordLine]);
    let r = await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice: 'claim' });
    expect(r.toasts).toEqual(['Your DM has already handed out the Flame Tongue.']);
    await t.conn.run("UPDATE loot SET status = 'draft'");
    r = await postAndFollow(brynB, `/loot/items/${potionLine}`, { choice: 'claim' });
    expect(r.toasts).toEqual(['That loot is no longer up for grabs.']);
  });

  it('shows the DM the claims, with a badge, and gives an item to who they pick', async () => {
    await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice: 'claim' });
    await postAndFollow(selaB, `/loot/items/${swordLine}`, { choice: 'claim' });
    const page = await dm.get(`/dm/loot/${id}`);
    expect(page.text).toContain('<strong>Wanted by</strong> Bryn, Sela');
    expect(page.text).toContain('Contested');
    expect(page.text).toContain('Roll for it');
    expect(page.text).toMatch(/<span id="loot-badge" class="badge">1<span class="visually-hidden"> claims to hand out<\/span><\/span>/);
    const r = await postAndFollow(dm, `/dm/loot-items/${swordLine}/give`, { to: String(sela) });
    expect(r.toasts).toEqual(['Gave the Flame Tongue to Sela.']);
    expect(await t.conn.all('SELECT character_id, item_id, quantity FROM inventory')).toEqual([{ character_id: sela, item_id: sword, quantity: 1 }]);
    expect(r.text).toContain('<span class="status status-approved">Given</span> to Sela');
    expect((await brynB.get('/loot')).text).toContain('<span class="status status-approved">Given</span> to Sela');
  });

  it('rolls for a contested item between its claimants only', async () => {
    let r = await postAndFollow(dm, `/dm/loot-items/${swordLine}/roll`);
    expect(r.toasts).toEqual(['Nobody is competing for the Flame Tongue.']);
    await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice: 'claim' });
    await postAndFollow(selaB, `/loot/items/${swordLine}`, { choice: 'claim' });
    r = await postAndFollow(dm, `/dm/loot-items/${swordLine}/roll`);
    const winner = Number(await t.conn.val('SELECT given_to FROM loot_items WHERE id = ?', [swordLine]));
    expect([bryn, sela]).toContain(winner);
    const name = winner === bryn ? 'Bryn' : 'Sela';
    expect(r.toasts).toEqual([`The dice chose ${name} for the Flame Tongue.`]);
    expect(await t.conn.val('SELECT character_id FROM inventory')).toBe(winner);
  });

  it('puts an item in the loot box, and finishes the haul once everything is settled', async () => {
    await postAndFollow(dm, `/dm/loot-items/${swordLine}/give`, { to: String(tam) });
    const r = await postAndFollow(dm, `/dm/loot-items/${potionLine}/box`);
    expect(r.toasts).toEqual(['Put the Potion of Healing in the loot box. That’s the whole haul handed out.']);
    expect(await t.conn.all('SELECT item_id, quantity FROM loot_box')).toEqual([{ item_id: potion, quantity: 2 }]);
    expect(await t.conn.val('SELECT status FROM loot')).toBe('done');
    expect((await brynB.get('/loot')).text).toContain('No loot to claim right now.');
  });

  it('settles what’s clear: single claims go to their claimant, unclaimed to the loot box, contested ones wait', async () => {
    const tooth = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Ogre tooth', 8, 0, 20)")).insertId;
    await t.conn.run("INSERT INTO loot_items (loot_id, item_id, quantity, notes) VALUES (?, ?, 1, '')", [id, tooth]);
    const toothLine = await lineId(id, tooth);
    await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice: 'claim' });
    await postAndFollow(selaB, `/loot/items/${swordLine}`, { choice: 'claim' });
    await postAndFollow(brynB, `/loot/items/${potionLine}`, { choice: 'claim' });
    await postAndFollow(selaB, `/loot/items/${toothLine}`, { choice: 'pass' });
    await dm.get(`/dm/loot/${id}`);
    const r = await postAndFollow(dm, `/dm/loot/${id}/settle`, { box: '1' });
    expect(r.toasts).toEqual(['Gave out 2 items and put 1 item in the loot box.']);
    expect(await t.conn.all('SELECT character_id, item_id FROM inventory')).toEqual([{ character_id: bryn, item_id: potion }]);
    expect(await t.conn.all('SELECT item_id FROM loot_box')).toEqual([{ item_id: tooth }]);
    expect(await t.conn.all("SELECT id FROM loot_items WHERE status = 'open'")).toEqual([{ id: swordLine }]);
    expect(await t.conn.val('SELECT status FROM loot')).toBe('open');
  });

  it('keeps claims tidy when a character leaves', async () => {
    await postAndFollow(brynB, `/loot/items/${swordLine}`, { choice: 'claim' });
    await postAndFollow(dm, `/dm/loot-items/${potionLine}/give`, { to: String(bryn) });
    await dm.get('/dm/party');
    await hxPost(dm, `/dm/party/${bryn}/delete`);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM loot_claims'))).toBe(0);
    expect(await t.conn.one('SELECT given_to, given_name FROM loot_items WHERE id = ?', [potionLine])).toEqual({ given_to: null, given_name: 'Bryn' });
  });
});

describe('claiming and handing out part of a stack', () => {
  let id: number;
  let line: number;
  let brynB: Browser;
  let selaB: Browser;

  const claim = (who: Browser, quantity: string, of = '4') => postAndFollow(who, `/loot/items/${line}`, { choice: 'claim', quantity, of });
  const give = (amounts: Record<number, string>, more: Record<string, string> = {}) =>
    postAndFollow(dm, `/dm/loot-items/${line}/give`, { of: '4', ...Object.fromEntries(Object.entries(amounts).map(([c, n]) => [`give[${c}]`, n])), ...more });
  const packs = () => t.conn.all('SELECT character_id, quantity FROM inventory WHERE item_id = ? ORDER BY character_id', [potion]);
  const open = () => t.conn.one("SELECT id, quantity FROM loot_items WHERE status = 'open'");
  /** What the DM's page fills in for a character. */
  const filledIn = (text: string, who: number) => text.match(new RegExp(`name="give\\[${who}\\]"[^>]* value="(\\d*)"`))?.[1];

  beforeEach(async () => {
    id = await haul('Ogre chest', 0, [[potion, 4]], 'open');
    line = await lineId(id, potion);
    brynB = await signIn('bryn');
    selaB = await signIn('sela');
    await dm.get(`/dm/loot/${id}`);
  });

  it('lets a player claim some of it, change how many, and see what others want', async () => {
    let r = await claim(brynB, '3');
    expect(r.toasts).toEqual(['You claimed 3 of the 4 × Potion of Healing.']);
    expect(r.text).toContain('You want 3');
    r = await claim(brynB, '2');
    expect(r.toasts).toEqual(['You claimed 2 of the 4 × Potion of Healing.']);
    r = await claim(selaB, '4');
    expect(r.toasts).toEqual(['You claimed all 4 × Potion of Healing.']);
    expect(r.text).toContain('Also wanted by Bryn (2)');
    expect(await t.conn.all('SELECT character_id, quantity FROM loot_claims ORDER BY character_id')).toEqual([
      { character_id: bryn, quantity: 2 },
      { character_id: sela, quantity: 4 },
    ]);
  });

  it('refuses a claim for none, too many, or not a whole number', async () => {
    for (const bad of ['0', '5']) {
      expect((await claim(brynB, bad)).toasts).toEqual(['Claim from 1 to 4 of the Potion of Healing.']);
    }
    for (const bad of ['1.5', '-1', 'some']) {
      expect((await claim(brynB, bad)).toasts).toEqual(['Write how many you want as a whole number.']);
    }
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM loot_claims'))).toBe(0);
  });

  it('isn’t contested until they claim more than there is, and fills in the DM’s numbers', async () => {
    await claim(brynB, '1');
    let r = await claim(selaB, '3');
    let { text } = await dm.get(`/dm/loot/${id}`);
    expect(text).toContain('<strong>Wanted by</strong> Bryn (1), Sela (3)');
    expect(text).not.toContain('Contested');
    expect(text).toContain('Give everyone what they claimed (4)');
    expect([bryn, sela, tam].map((c) => filledIn(text, c))).toEqual(['1', '3', '']);
    r = await claim(brynB, '3');
    ({ text } = await dm.get(`/dm/loot/${id}`));
    expect(r.text).toContain('You want 3');
    expect(text).toContain('Contested');
    expect(text).not.toContain('Give everyone what they claimed');
    expect([bryn, sela, tam].map((c) => filledIn(text, c))).toEqual(['2', '2', '']); // dealt out one at a time
  });

  it('gives each character as many as the DM writes, whatever they claimed', async () => {
    await claim(brynB, '4');
    const r = await give({ [bryn]: '1', [sela]: '2', [tam]: '1' });
    expect(r.toasts).toEqual(['Gave out the Potion of Healing: Bryn 1, Sela 2, Tam 1. That’s the whole haul handed out.']);
    expect(await packs()).toEqual([
      { character_id: bryn, quantity: 1 },
      { character_id: sela, quantity: 2 },
      { character_id: tam, quantity: 1 },
    ]);
    expect(await t.conn.all("SELECT character_name, quantity FROM inventory_log WHERE action = 'loot' ORDER BY character_name")).toEqual([
      { character_name: 'Bryn', quantity: 1 },
      { character_name: 'Sela', quantity: 2 },
      { character_name: 'Tam', quantity: 1 },
    ]);
    expect(await t.conn.all('SELECT given_name, quantity, status FROM loot_items ORDER BY given_name')).toEqual([
      { given_name: 'Bryn', quantity: 1, status: 'given' },
      { given_name: 'Sela', quantity: 2, status: 'given' },
      { given_name: 'Tam', quantity: 1, status: 'given' },
    ]);
    expect((await dm.get('/dm/loot')).text).toContain('4 items'); // still 4, however it was split
  });

  it('leaves the rest up for claims, taking what they got off their claim', async () => {
    await claim(brynB, '3');
    await claim(selaB, '1');
    const r = await give({ [bryn]: '1', [sela]: '1', [tam]: '' });
    expect(r.toasts).toEqual(['Gave out the Potion of Healing: Bryn 1, Sela 1. 2 still to hand out.']);
    expect(await open()).toEqual({ id: line, quantity: 2 });
    // Bryn still wants the 2 they’re short; Sela has all they asked for, and isn't asked again.
    expect(r.text).toContain('<strong>Wanted by</strong> Bryn (2)');
    expect(await t.conn.all('SELECT character_id, choice, quantity FROM loot_claims ORDER BY character_id')).toEqual([
      { character_id: bryn, choice: 'claim', quantity: 2 },
      { character_id: sela, choice: 'pass', quantity: null },
    ]);
    const page = await selaB.get('/loot');
    expect(page.text).toContain('<span class="status status-approved">Given</span> to you');
    expect(page.text).toMatch(/<span id="loot-badge" class="badge badge-empty">/);
    expect((await claim(selaB, '3', '2')).toasts).toEqual(['Claim from 1 to 2 of the Potion of Healing.']);
  });

  it('refuses a number chosen before some of it was handed out, which may have gone to them', async () => {
    await claim(brynB, '2');
    expect((await brynB.get('/loot')).text).toContain('<input type="hidden" name="of" value="4">');
    await give({ [bryn]: '2' });
    const r = await claim(brynB, '1'); // "make that 1", from the page still saying they want 2
    expect(r.toasts).toEqual(['There are 2 × Potion of Healing left to claim now. Check how many more you want.']);
    expect(await t.conn.val('SELECT choice FROM loot_claims')).toBe('pass');
    expect((await claim(brynB, '1', '2')).toasts).toEqual(['You claimed 1 of the 2 × Potion of Healing.']); // meaning it
  });

  it('keeps what the DM typed when it’s refused, on that stack only', async () => {
    await t.conn.run("INSERT INTO loot_items (loot_id, item_id, quantity, notes) VALUES (?, ?, 4, 'dusty')", [id, potion]);
    await claim(brynB, '1');
    let r = await give({ [bryn]: '3', [sela]: '2', [tam]: '' }, { line: String(line), box: '1' });
    expect(r.toasts).toEqual(['That’s 5 × Potion of Healing, but there are only 4.']);
    const rows = r.text.split('<tr id="loot-line-').slice(1);
    const row = rows.find((x) => x.startsWith(`${line}"`))!;
    const other = rows.find((x) => !x.startsWith(`${line}"`))!;
    expect([bryn, sela, tam].map((c) => filledIn(row, c))).toEqual(['3', '2', '']);
    expect(row).toContain('name="box" value="1" checked');
    expect([bryn, sela, tam].map((c) => filledIn(other, c))).toEqual(['', '', '']);
    expect(other).not.toContain('name="box" value="1" checked');
    expect(filledIn((await dm.get(`/dm/loot/${id}`)).text, bryn)).toBe('1'); // only once: then back to the claims
    // Numbers for a stack that has changed since may be the ones already given, so they aren't filled in again.
    await give({ [bryn]: '1' }, { line: String(line) });
    r = await give({ [bryn]: '1' }, { line: String(line) });
    expect(r.toasts).toEqual(['There are 3 × Potion of Healing left now, not 4. Check the numbers and try again.']);
    expect(filledIn(r.text, bryn)).toBe('');
  });

  it('asks before taking a stack out of a haul the party is claiming from', async () => {
    const { text } = await dm.get(`/dm/loot/${id}`);
    expect(text).toContain(`action="/dm/loot-items/${line}/delete" hx-confirm="Take all 4 × Potion of Healing out of the haul? Nobody gets them."`);
  });

  it('never counts a claim for more than is left', async () => {
    await claim(selaB, '4');
    await give({ [bryn]: '3' });
    const { text } = await dm.get(`/dm/loot/${id}`);
    expect(text).toContain('<strong>Wanted by</strong> Sela');
    expect(text).not.toContain('Contested');
    const r = await postAndFollow(dm, `/dm/loot/${id}/settle`);
    expect(r.toasts).toEqual(['Gave out 1 item. That’s all of Ogre chest.']);
    expect(await packs()).toEqual([
      { character_id: bryn, quantity: 3 },
      { character_id: sela, quantity: 1 },
    ]);
  });

  it('puts the rest in the loot box when the DM ticks it', async () => {
    const r = await give({ [bryn]: '1' }, { box: '1' });
    expect(r.toasts).toEqual(['Gave out the Potion of Healing: Bryn 1. Put the other 3 in the loot box. That’s the whole haul handed out.']);
    expect(await t.conn.all('SELECT item_id, quantity FROM loot_box')).toEqual([{ item_id: potion, quantity: 3 }]);
  });

  it('refuses numbers that don’t work, or a form sent twice, changing nothing', async () => {
    expect((await give({ [bryn]: '3', [sela]: '2' })).toasts).toEqual(['That’s 5 × Potion of Healing, but there are only 4.']);
    expect((await give({ [bryn]: '', [sela]: '0' })).toasts).toEqual(['Write how many of the Potion of Healing each of them gets.']);
    expect((await give({ [bryn]: '1.5' })).toasts).toEqual(['Write how many each of them gets as a whole number, or leave it blank for none.']);
    expect((await give({ [bryn]: '-1', [sela]: '2' })).toasts).toEqual(['Write how many each of them gets as a whole number, or leave it blank for none.']);
    expect((await give({ 9999: '1' })).toasts).toEqual(['Someone you picked has left the party. Reload the page.']);
    expect(await packs()).toEqual([]);
    await give({ [bryn]: '2' });
    expect((await give({ [bryn]: '2' })).toasts).toEqual(['There are 2 × Potion of Healing left now, not 4. Check the numbers and try again.']);
    expect(await packs()).toEqual([{ character_id: bryn, quantity: 2 }]);
  });

  it('settles what everyone claimed, boxing what’s left over', async () => {
    await claim(brynB, '1');
    await claim(selaB, '2');
    const r = await postAndFollow(dm, `/dm/loot/${id}/settle`, { box: '1' });
    expect(r.toasts).toEqual(['Gave out 3 items and put 1 item in the loot box. That’s all of Ogre chest.']);
    expect(await packs()).toEqual([
      { character_id: bryn, quantity: 1 },
      { character_id: sela, quantity: 2 },
    ]);
  });

  it('rolls for who goes first, each getting what they claimed until it runs out', async () => {
    await claim(brynB, '1');
    await claim(selaB, '3');
    expect((await postAndFollow(dm, `/dm/loot-items/${line}/roll`)).toasts).toEqual(['Nobody is competing for the Potion of Healing.']);
    await claim(brynB, '3');
    const r = await postAndFollow(dm, `/dm/loot-items/${line}/roll`);
    expect([
      'The dice shared out the Potion of Healing: Bryn 3, Sela 1. That’s the whole haul handed out.',
      'The dice shared out the Potion of Healing: Sela 3, Bryn 1. That’s the whole haul handed out.',
    ]).toContain(r.toasts[0]);
    expect(Number(await t.conn.val('SELECT SUM(quantity) FROM inventory'))).toBe(4);
  });

  it('reads a claim from before claims had numbers as the whole stack', async () => {
    await t.conn.run("INSERT INTO loot_claims (loot_item_id, character_id, choice, created_at) VALUES (?, ?, 'claim', '2026-12-01')", [line, bryn]);
    expect((await dm.get(`/dm/loot/${id}`)).text).toContain('<strong>Wanted by</strong> Bryn (4)');
    await give({ [bryn]: '1' });
    expect(await t.conn.val('SELECT quantity FROM loot_claims')).toBe(3);
  });
});

describe('the loot box', () => {
  let swordRow: number;
  let potionRow: number;

  beforeEach(async () => {
    swordRow = (await t.conn.run("INSERT INTO loot_box (campaign_id, item_id, quantity, notes) VALUES (1, ?, 1, '')", [sword])).insertId;
    potionRow = (await t.conn.run("INSERT INTO loot_box (campaign_id, item_id, quantity, notes) VALUES (1, ?, 3, '')", [potion])).insertId;
    await dm.get('/dm/loot');
  });

  it('lists what’s in it, with what it’s worth', async () => {
    const page = await dm.get('/dm/loot');
    expect(page.text).toContain('Flame Tongue');
    expect(page.text).toContain('(all of it comes to 5,150 gp)');
    expect(page.text).toContain('Sell and split evenly');
    const player = await signIn('bryn');
    expect((await player.get('/loot')).text).toContain('What the party didn’t want');
  });

  it('gives a stack to a character, and throws one away', async () => {
    let r = await postAndFollow(dm, `/dm/loot-box/${potionRow}/give`, { to: String(sela) });
    expect(r.toasts).toEqual(['Gave 3 × Potion of Healing to Sela.']);
    expect(await t.conn.one("SELECT character_name, quantity, detail FROM inventory_log WHERE action = 'loot'")).toEqual({
      character_name: 'Sela',
      quantity: 3,
      detail: 'From the loot box',
    });
    r = await postAndFollow(dm, `/dm/loot-box/${swordRow}/delete`);
    expect(r.toasts).toEqual(['Threw the Flame Tongue out of the loot box.']);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM loot_box'))).toBe(0);
  });

  it('sells at the catalog’s value, split evenly', async () => {
    const r = await postAndFollow(dm, '/dm/loot-box/sell', { 'sell[]': [String(potionRow)], mode: 'even', price: '', 'share[]': [String(bryn), String(sela)] });
    expect(r.toasts).toEqual(['Sold 3 × Potion of Healing for 150 gp: Bryn 75 gp, Sela 75 gp.']);
    expect(await t.conn.all('SELECT name, coin_cp FROM characters ORDER BY name')).toEqual([
      { name: 'Bryn', coin_cp: 7500 },
      { name: 'Sela', coin_cp: 7500 },
      { name: 'Tam', coin_cp: 0 },
    ]);
    expect(await t.conn.all('SELECT item_id FROM loot_box')).toEqual([{ item_id: sword }]);
    expect(await t.conn.one("SELECT coin_cp, detail FROM inventory_log WHERE action = 'loot_sale' LIMIT 1")).toEqual({
      coin_cp: 7500,
      detail: 'Sold 3 × Potion of Healing',
    });
  });

  it('sells at the DM’s price, all to one', async () => {
    const r = await postAndFollow(dm, '/dm/loot-box/sell', { 'sell[]': [String(potionRow), String(swordRow)], mode: 'one', price: '2,000 gp', one: String(tam) });
    expect(r.toasts).toEqual(['Sold Flame Tongue, 3 × Potion of Healing for 2,000 gp: Tam 2,000 gp.']);
    expect(Number(await t.conn.val('SELECT coin_cp FROM characters WHERE id = ?', [tam]))).toBe(200000);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM loot_box'))).toBe(0);
  });

  it('sells for the shares the DM writes', async () => {
    const r = await postAndFollow(dm, '/dm/loot-box/sell', {
      'sell[]': [String(swordRow)],
      mode: 'custom',
      [`amount[${bryn}]`]: '300 gp',
      [`amount[${sela}]`]: '',
      [`amount[${tam}]`]: '50 gp',
    });
    expect(r.toasts).toEqual(['Sold Flame Tongue for 350 gp: Bryn 300 gp, Tam 50 gp.']);
    expect(await t.conn.all('SELECT name, coin_cp FROM characters ORDER BY name')).toEqual([
      { name: 'Bryn', coin_cp: 30000 },
      { name: 'Sela', coin_cp: 0 },
      { name: 'Tam', coin_cp: 5000 },
    ]);
  });

  it('puts the proceeds in the party purse while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    await dm.get('/dm/loot');
    const r = await postAndFollow(dm, '/dm/loot-box/sell', { 'sell[]': [String(potionRow)], mode: 'even', price: '100 gp' });
    expect(r.toasts).toEqual(['Sold 3 × Potion of Healing for 100 gp, into the party purse.']);
    expect(Number(await t.conn.val('SELECT purse_cp FROM campaigns'))).toBe(10000);
    expect(await t.conn.one("SELECT party, coin_cp FROM inventory_log WHERE action = 'loot_sale'")).toEqual({ party: 1, coin_cp: 10000 });
  });

  it('refuses a sale with nothing ticked, nobody to pay, a bad price, or a stack that’s gone', async () => {
    let r = await postAndFollow(dm, '/dm/loot-box/sell', { mode: 'even', 'share[]': [String(bryn)] });
    expect(r.toasts).toEqual(['Tick what to sell.']);
    r = await postAndFollow(dm, '/dm/loot-box/sell', { 'sell[]': [String(potionRow)], mode: 'even' });
    expect(r.toasts).toEqual(['Tick who shares the proceeds.']);
    r = await postAndFollow(dm, '/dm/loot-box/sell', { 'sell[]': [String(potionRow)], mode: 'even', price: 'a lot', 'share[]': [String(bryn)] });
    expect(r.toasts).toEqual(['Write the sale price like “40 gp”, or leave it blank to sell at the catalog’s value.']);
    r = await postAndFollow(dm, '/dm/loot-box/sell', { 'sell[]': [String(potionRow)], mode: 'custom' });
    expect(r.toasts).toEqual(['Write how much each of them gets.']);
    await t.conn.run('DELETE FROM loot_box WHERE id = ?', [potionRow]);
    r = await postAndFollow(dm, '/dm/loot-box/sell', { 'sell[]': [String(potionRow)], mode: 'one', one: String(bryn) });
    expect(r.toasts).toEqual(['Some of that has already left the loot box. Reload the page.']);
    expect(Number(await t.conn.val('SELECT SUM(coin_cp) FROM characters'))).toBe(0);
  });

  it('keeps what the DM ticked and typed when a sale is refused', async () => {
    const r = await postAndFollow(dm, '/dm/loot-box/sell', {
      'sell[]': [String(potionRow)],
      mode: 'custom',
      price: '40 gp',
      one: String(sela),
      'share[]': [String(tam)],
      [`amount[${bryn}]`]: '10 gp',
      [`amount[${sela}]`]: 'a <lot>',
    });
    expect(r.toasts).toEqual(['Write each share like “10 gp” or “2 gp 5 sp”, or leave it blank for nothing.']);
    const ticked = (text: string) => [...text.matchAll(/name="(sell|share)\[\]" value="(\d+)"[^>]* checked/g)].map((m) => [m[1], Number(m[2])]);
    expect(ticked(r.text)).toEqual([
      ['sell', potionRow],
      ['share', tam],
    ]);
    expect(r.text).toMatch(/name="price"[^>]* value="40 gp"/);
    expect(r.text).toMatch(new RegExp(`name="one">[^]*?<option value="${sela}" selected`));
    expect(r.text).toMatch(new RegExp(`name="amount\\[${bryn}\\]"[^>]* value="10 gp"`));
    expect(r.text).toMatch(new RegExp(`name="amount\\[${sela}\\]"[^>]* value="a &lt;lot&gt;"`));
    // Asked for again, the form starts afresh.
    expect(ticked((await dm.get('/dm/loot')).text)).toEqual([
      ['share', bryn],
      ['share', sela],
      ['share', tam],
    ]);
  });

  it('keeps looted items in the catalog while they wait, and lets them go once handed out', async () => {
    // Only the campaign's own items can be deleted: the template's stay for every campaign.
    await t.conn.run('UPDATE items SET owner_campaign_id = 1 WHERE id = ?', [potion]);
    await dm.get('/dm/catalog');
    let res = await hxPost(dm, `/dm/catalog/${potion}/delete`);
    expect(JSON.parse(res.headers['hx-trigger']!)['qm-toast'].items[0].message).toContain('loot still to hand out or the loot box');
    const tooth = (await t.conn.run("INSERT INTO items (ruleset, owner_campaign_id, name, category_id, weight, price_cp) VALUES ('5e', 1, 'Ogre tooth', 8, 0, 20)")).insertId;
    const id = await haul('Ogre chest', 0, [[tooth, 1]], 'open');
    res = await hxPost(dm, `/dm/catalog/${tooth}/delete`);
    expect(JSON.parse(res.headers['hx-trigger']!)['qm-toast'].items[0].kind).toBe('error'); // still to hand out
    await t.conn.run("UPDATE loot_items SET status = 'given', given_name = 'Bryn' WHERE loot_id = ?", [id]);
    res = await hxPost(dm, `/dm/catalog/${tooth}/delete`);
    expect(res.status).toBe(200);
    expect(await t.conn.val('SELECT 1 FROM items WHERE id = ?', [tooth])).toBeNull();
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM loot_items'))).toBe(0);
  });

  it('keeps a campaign with a loot box from being deleted', async () => {
    await t.conn.run("INSERT INTO campaigns (owner_user_id, name, created_at) VALUES (1, 'Second', '2026-01-01')");
    await t.conn.run('UPDATE loot_box SET campaign_id = 2');
    await dm.get('/dm/campaigns');
    const r = await postAndFollow(dm, '/dm/campaigns/2/delete');
    expect(r.toasts).toEqual(['Remove Second’s characters, stores, party stash and loot before deleting it.']);
  });
});
