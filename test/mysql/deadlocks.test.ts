// Two requests that lock the same rows in opposite orders, which MySQL ends by failing one of them. SQLite runs one
// transaction at a time, so it can't show this.

import { setTimeout as sleep } from 'node:timers/promises';
import { beforeEach, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toastsOf, type TestApp } from '../helpers.js';

let t: TestApp;
let dm: Browser;
let store: number;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  store = (await t.conn.run("INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (1, 'Anvil', '', '', 1, '2026-01-01 00:00:00')")).insertId;
});

/** Put a new item on the shelf, and return the line's id. */
async function stock(name: string): Promise<number> {
  const item = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, price_cp) VALUES ('5e', ?, 1, 1000)", [name])).insertId;
  return (await t.conn.run('INSERT INTO store_stock (store_id, item_id, price_cp) VALUES (?, ?, 1000)', [store, item])).insertId;
}

/** Add a player to the party, and sign them in at the shop. */
async function player(name: string): Promise<Browser> {
  await dm.post('/dm/party', { name, username: name, password: 'adventure' });
  const b = new Browser(t.app);
  await b.post('/login', { username: name, password: 'adventure' });
  await b.get(`/shop/${store}`);
  return b;
}

const add = (b: Browser, line: number) => hxPost(b, `/shop/${store}/add`, { stock_id: String(line) }).then((res) => res);

it('a player can withdraw a cart while the DM pulls what it holds from the shelf', async () => {
  const line = await stock('Shield');
  const bryn = await player('bryn');
  expect((await add(bryn, line)).status).toBe(200);
  expect((await hxPost(bryn, `/shop/${store}/submit`)).status).toBe(200);

  // The withdrawal locks the cart, then stops for a moment before it looks at the shelf, so the DM's request gets there
  // first and then wants the cart.
  await t.conn.run('CREATE TRIGGER slow_carts AFTER UPDATE ON carts FOR EACH ROW DO SLEEP(1)');
  const withdraw = hxPost(bryn, `/shop/${store}/withdraw`).then((res) => res);
  await sleep(300);
  const pull = hxPost(dm, `/dm/stock/${line}/delete`).then((res) => res);
  const [withdrawn, pulled] = await Promise.all([withdraw, pull]);

  expect([withdrawn.status, pulled.status]).toEqual([200, 200]);
  expect(toastsOf(pulled)).toEqual([{ message: 'Pulled Shield from the shelf.', kind: 'ok' }]);
  expect(toastsOf(withdrawn)[0]!.message).toContain('Cart withdrawn.');
  expect(await t.conn.all('SELECT status FROM carts')).toEqual([{ status: 'open' }]);
  expect(Number(await t.conn.val('SELECT (SELECT COUNT(*) FROM store_stock) + (SELECT COUNT(*) FROM cart_items)'))).toBe(0);
});

it('adding, withdrawing, approving, hiding, repricing and pulling can all happen at once', async () => {
  const players = [await player('bryn'), await player('mira'), await player('tor')] as const;
  await t.conn.run('UPDATE characters SET coin_cp = 1000000');
  for (let round = 0; round < 8; round++) {
    const lines = [await stock(`Shield ${round}`), await stock(`Rope ${round}`), await stock(`Lamp ${round}`)] as const;
    for (const b of players) for (const line of lines) await add(b, line);
    // The first two carts go to the DM; the third stays open.
    for (const b of players.slice(0, 2)) await hxPost(b, `/shop/${store}/submit`);
    const cart = Number(await t.conn.val("SELECT MIN(id) FROM carts WHERE status = 'submitted'"));
    const vals = new RegExp(`/dm/carts/${cart}/approve" hx-vals='([^']*)'`).exec((await dm.get('/dm/carts')).text)![1]!;
    const { seen } = JSON.parse(vals.replaceAll('&quot;', '"')) as { seen: string };
    const answers = await Promise.all([
      hxPost(dm, `/dm/carts/${cart}/approve`, { seen }),
      hxPost(players[0], `/shop/${store}/withdraw`),
      hxPost(players[1], `/shop/${store}/withdraw`),
      add(players[2], lines[0]),
      add(players[2], lines[1]),
      hxPost(dm, `/dm/stock/${lines[0]}/delete`),
      hxPost(dm, `/dm/stock/${lines[1]}/viewers`, { 'viewers_shown[]': ['1', '2', '3'] }),
      hxPost(dm, `/dm/stock/${lines[2]}`, { price: '5 gp', quantity: '', notes: '' }),
    ]);
    // A refusal, such as withdrawing a cart that was just approved, is a 4xx. Only a failure is a 500.
    expect(answers.map((res) => res.status).filter((status) => status >= 500)).toEqual([]);
    await t.conn.run('DELETE FROM carts');
  }
});

it('a player can hand an item over while the DM sets who sees their pack', async () => {
  const bryn = await player('bryn');
  await player('tamsin');
  const idOf = async (name: string) => Number(await t.conn.val('SELECT id FROM characters WHERE name = ?', [name]));
  const [brynId, tamsinId] = [await idOf('bryn'), await idOf('tamsin')];
  const item = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, price_cp) VALUES ('5e', 'Rope', 1, 100)")).insertId;
  const stack = (await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 2)', [brynId, item])).insertId;

  // The save locks Bryn, then stops for a moment before it needs Tamsin, so the gift gets to Tamsin first and then needs Bryn.
  await t.conn.run('CREATE TRIGGER slow_viewers BEFORE INSERT ON pack_viewers FOR EACH ROW DO SLEEP(1)');
  const save = hxPost(dm, `/dm/inventory/${brynId}/viewers`, { access: 'chosen', 'viewers[]': String(tamsinId) }).then((res) => res);
  await sleep(300);
  const give = hxPost(bryn, `/pack/${stack}/give`, { to: String(tamsinId), quantity: '1' }).then((res) => res);
  const [saved, given] = await Promise.all([save, give]);

  expect([saved.status, given.status]).toEqual([200, 200]);
  expect(await t.conn.all('SELECT character_id, viewer_id FROM pack_viewers')).toEqual([{ character_id: brynId, viewer_id: tamsinId }]);
  expect(Number(await t.conn.val('SELECT quantity FROM inventory WHERE character_id = ?', [tamsinId]))).toBe(1);
});

it('the DM can remove a player while saving who sees a pack that player was shown', async () => {
  const idOf = async (name: string) => Number(await t.conn.val('SELECT id FROM characters WHERE name = ?', [name]));
  await player('bryn');
  await dm.post('/dm/party', { name: 'ship' });
  const [brynId, ship] = [await idOf('bryn'), await idOf('ship')];
  const show = () => hxPost(dm, `/dm/inventory/${ship}/viewers`, { access: 'chosen', 'viewers[]': String(brynId) }).then((res) => res);
  expect((await show()).status).toBe(200);

  // Saving again clears Bryn's row, then stops for a moment before it needs Bryn to put it back, so the removal gets to
  // Bryn first and then needs that row.
  await t.conn.run('CREATE TRIGGER slow_viewers BEFORE INSERT ON pack_viewers FOR EACH ROW DO SLEEP(1)');
  const save = show();
  await sleep(300);
  const remove = hxPost(dm, `/dm/party/${brynId}/delete`).then((res) => res);
  const [saved, removed] = await Promise.all([save, remove]);

  expect([saved.status, removed.status]).toEqual([200, 200]);
  expect(Number(await t.conn.val('SELECT COUNT(*) FROM characters WHERE id = ?', [brynId]))).toBe(0);
  expect(Number(await t.conn.val('SELECT COUNT(*) FROM pack_viewers'))).toBe(0);
});
