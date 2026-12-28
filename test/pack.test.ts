import { beforeEach, describe, expect, it } from 'vitest';
import { bundleOf } from '../src/repo/inventory.js';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let player: Browser;
let bryn: number;
let stack: number;
let ruby: number;

/** Post a pack form and follow it back to the pack, returning the page's toasts. */
async function packPost(path: string, form: Record<string, unknown> = {}): Promise<string[]> {
  const res = await player.post(path, form);
  expect(res.headers.location).toBe('/pack');
  return toasts((await player.follow(res)).text);
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  await t.conn.run("UPDATE characters SET coin_cp = 1234, class_label = 'Rogue 3' WHERE id = ?", [bryn]);
  ruby = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Ruby', 8, 0.5, 5000)")).insertId;
  stack = (await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 3, ?)', [bryn, ruby, 'cut'])).insertId;
  player = new Browser(t.app);
  await player.post('/login', { username: 'bryn', password: 'adventure' });
  await player.get('/pack');
});

describe('My pack', () => {
  it('shows the pack, the purse and what it weighs', async () => {
    const page = await player.get('/pack');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h1 class="page-title">Bryn’s Pack</h1>');
    expect(page.text).toContain('Rogue 3');
    expect(page.text).toContain('<strong class="gp">12</strong> gp');
    expect(page.text).toContain('<strong class="sp">3</strong> sp');
    expect(page.text).toContain('Ruby');
    expect(page.text).toContain('The catalog prices it at 50 gp each.');
    expect(page.text).toContain('Total carried: <strong style="color:var(--ink)">1.5 lb</strong>');
    expect(page.text).not.toContain('Party stash');
  });

  it('lists orders and their DM notes', async () => {
    await t.conn.run("INSERT INTO stores (campaign_id, name, kind, is_open, created_at) VALUES (1, 'The Rusty Anvil', 'Smithy', 1, '2026-01-01 00:00:00')");
    await t.conn.run(
      "INSERT INTO carts (character_id, store_id, status, dm_note, created_at, submitted_at, decided_at) VALUES (?, 1, 'declined', 'Closed', '2026-01-01', '2026-01-01', '2026-01-02')",
      [bryn],
    );
    const page = await player.get('/pack');
    expect(page.text).toContain('Your orders');
    expect(page.text).toContain('<strong>The Rusty Anvil</strong> · 0 items · 0 gp');
    expect(page.text).toContain('DM: “Closed”');
  });

  it('is only for players', async () => {
    expect((await dm.get('/pack')).headers.location).toBe('/');
  });
});

describe('sorting and pinning', () => {
  let bullets: number;
  let abacus: number;

  /** The pack's items, top to bottom. */
  const order = async (path = '/pack') => [...(await player.get(path)).text.matchAll(/<div class="item-name">([^<]*)<\/div>/g)].map((m) => m[1]);
  const pin = (id: number, pinned: 0 | 1) => packPost(`/pack/${id}/pin`, { pinned });

  beforeEach(async () => {
    // By category: Sling bullet (ammunition), Abacus (gear), Ruby (treasure). By weight: Sling bullet 3 lb, Ruby 1.5 lb,
    // Abacus 1 lb. By name: Abacus, Ruby, Sling bullet.
    const sling = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Sling bullet', 3, 0.15, 1)")).insertId;
    const abacusItem = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Abacus', 5, 1, 200)")).insertId;
    bullets = (await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 20)', [bryn, sling])).insertId;
    abacus = (await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 1)', [bryn, abacusItem])).insertId;
  });

  it('sorts by category, name or weight, either way, and remembers the choice', async () => {
    expect(await order()).toEqual(['Sling bullet', 'Abacus', 'Ruby']);
    // A column on its own goes descending.
    expect(await order('/pack?sort=weight')).toEqual(['Sling bullet', 'Ruby', 'Abacus']);
    expect(await order()).toEqual(['Sling bullet', 'Ruby', 'Abacus']);
    expect(await order('/pack?sort=weight&dir=asc')).toEqual(['Abacus', 'Ruby', 'Sling bullet']);
    expect(await order('/pack?sort=name&dir=desc')).toEqual(['Sling bullet', 'Ruby', 'Abacus']);
    expect(await order('/pack?sort=name&dir=asc')).toEqual(['Abacus', 'Ruby', 'Sling bullet']);
    // Something it doesn't know keeps the last choice.
    expect(await order('/pack?sort=bogus&dir=desc')).toEqual(['Abacus', 'Ruby', 'Sling bullet']);
    expect(await order('/pack?sort=category&dir=desc')).toEqual(['Ruby', 'Abacus', 'Sling bullet']);
    expect(await order('/pack?sort=category&dir=sideways')).toEqual(['Ruby', 'Abacus', 'Sling bullet']);
    expect(await order('/pack?sort=category&dir=asc')).toEqual(['Sling bullet', 'Abacus', 'Ruby']);
  });

  it('sorts from the column headings, descending first, then the other way, with an arrow on the sorted one', async () => {
    let page = (await player.get('/pack')).text;
    expect(page).toContain(
      '<th aria-sort="ascending"><a class="sort-link sorted" href="/pack?sort=category&amp;dir=desc">Category<span class="sort-arrow" aria-hidden="true">▲</span><span class="visually-hidden">, sort in reverse catalog order</span></a></th>',
    );
    expect(page).toContain('<th><a class="sort-link" href="/pack?sort=name&amp;dir=desc">Item<span class="visually-hidden">, sort Z to A</span></a></th>');
    expect(page).toContain('<th><a class="sort-link" href="/pack?sort=weight&amp;dir=desc">Weight<span class="visually-hidden">, sort heaviest first</span></a></th>');
    expect(page).toContain('<th>Qty</th>');
    page = (await player.get('/pack?sort=weight&dir=desc')).text;
    expect(page).toContain('<th aria-sort="descending"><a class="sort-link sorted" href="/pack?sort=weight&amp;dir=asc">Weight<span class="sort-arrow" aria-hidden="true">▼</span>');
    expect(page).toContain('href="/pack?sort=category&amp;dir=desc">Category<span class="visually-hidden">');
    page = (await player.get('/pack?sort=weight&dir=asc')).text;
    expect(page).toContain('<th aria-sort="ascending"><a class="sort-link sorted" href="/pack?sort=weight&amp;dir=desc">Weight<span class="sort-arrow" aria-hidden="true">▲</span>');
  });

  it("doesn't offer to sort a pack of one", async () => {
    await t.conn.run('DELETE FROM inventory WHERE id IN (?, ?)', [bullets, abacus]);
    const page = (await player.get('/pack')).text;
    expect(page).toContain('<thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Weight</th>');
    expect(page).not.toContain('sort-link');
  });

  it('ties stacks that show the same weight, going by name', async () => {
    // 10 × 0.15 is 1.5000000000000002 as a float, but shows as 1.5 lb, as Ruby does.
    await t.conn.run('UPDATE inventory SET quantity = 10 WHERE id = ?', [bullets]);
    expect(await order('/pack?sort=weight&dir=desc')).toEqual(['Ruby', 'Sling bullet', 'Abacus']);
    expect(await order('/pack?sort=weight&dir=asc')).toEqual(['Abacus', 'Ruby', 'Sling bullet']);
  });

  it('sorts accented names among the rest', async () => {
    const elixir = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Élixir', 4, 0, 1)")).insertId;
    await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 1)', [bryn, elixir]);
    expect(await order('/pack?sort=name&dir=asc')).toEqual(['Abacus', 'Élixir', 'Ruby', 'Sling bullet']);
  });

  it('keeps pinned stacks at the top, however it is sorted', async () => {
    expect(await pin(stack, 1)).toContain('Pinned Ruby to the top of your pack.');
    expect(await order('/pack?sort=name&dir=asc')).toEqual(['Ruby', 'Abacus', 'Sling bullet']);
    await pin(bullets, 1);
    expect(await order()).toEqual(['Ruby', 'Sling bullet', 'Abacus']);
    expect(await order('/pack?sort=category&dir=asc')).toEqual(['Sling bullet', 'Ruby', 'Abacus']);
    const page = await player.get('/pack');
    expect(page.text).toContain(`<tr id="pack-row-${stack}" class="pinned">`);
    expect(page.text).toContain('aria-pressed="true" aria-label="Pin Ruby to the top"');
    expect(page.text).toContain('aria-pressed="false" aria-label="Pin Abacus to the top"');
    expect(await pin(stack, 0)).toContain('Unpinned Ruby.');
    expect(await order()).toEqual(['Sling bullet', 'Abacus', 'Ruby']);
    // Pinning twice is the same as once.
    await pin(abacus, 1);
    await pin(abacus, 1);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM pack_pins WHERE character_id = ?', [bryn]))).toBe(2);
  });

  it('stays pinned when the last one is used up and put back, and redraws the row pinned', async () => {
    await pin(stack, 1);
    let res = await hxPost(player, `/pack/${stack}/qty`, { delta: '-1' });
    expect(res.text).toContain(`<tr id="pack-row-${stack}" class="pinned">`);
    expect(res.text).toContain('aria-pressed="true" aria-label="Pin Ruby to the top"');
    res = await hxPost(player, `/pack/${stack}/qty`, { delta: '-2' });
    // A used-up row has no stack left to pin.
    expect(res.text).not.toContain('pin-btn');
    await hxPost(player, '/pack/put-back', { item_id: ruby, notes: 'cut', delta: '1' });
    expect(await order('/pack?sort=name&dir=asc')).toEqual(['Ruby', 'Abacus', 'Sling bullet']);
  });

  it('unpins a stack whose last one leaves the pack some other way', async () => {
    const pins = async () => (await t.conn.all<{ item_id: number }>('SELECT item_id FROM pack_pins ORDER BY item_id')).map((p) => Number(p.item_id));
    await pin(stack, 1);
    await pin(abacus, 1);
    const abacusItem = Number(await t.conn.val('SELECT item_id FROM inventory WHERE id = ?', [abacus]));
    // The DM takes the rubies away.
    await hxPost(dm, `/dm/inv/${stack}/qty`, { delta: '-3' });
    expect(await pins()).toEqual([abacusItem]);
    // The abacus is sold.
    await packPost(`/pack/${abacus}/sell`, { quantity: '1', price: '1 gp' });
    const sale = Number(await t.conn.val('SELECT id FROM sales ORDER BY id DESC LIMIT 1'));
    await dm.get('/dm/sales');
    await hxPost(dm, `/dm/sales/${sale}/accept`);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory WHERE id = ?', [abacus]))).toBe(0);
    expect(await pins()).toEqual([]);
  });

  it('unpins a stack all given away, or all put in the party stash', async () => {
    const pins = async () => (await t.conn.all<{ item_id: number }>('SELECT item_id FROM pack_pins')).map((p) => Number(p.item_id));
    await dm.post('/dm/party', { name: 'Cora', username: 'cora', password: 'adventure' });
    const cora = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Cora'"));
    await pin(stack, 1);
    await packPost(`/pack/${stack}/give`, { to: String(cora), quantity: '2' });
    expect(await pins()).toEqual([ruby]);
    expect(await packPost(`/pack/${stack}/give`, { to: String(cora), quantity: '1' })).toContain('Gave 1 × Ruby to Cora.');
    expect(await pins()).toEqual([]);

    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 500');
    await pin(abacus, 1);
    expect(await packPost(`/pack/${abacus}/stash`, { quantity: '1' })).toContain('Put 1 × Abacus in the party stash.');
    expect(await pins()).toEqual([]);
  });

  it("won't pin a stack that's gone", async () => {
    const gone = stack;
    await t.conn.run('DELETE FROM inventory WHERE id = ?', [gone]);
    expect(await pin(gone, 1)).toContain('That item is no longer in your pack.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM pack_pins'))).toBe(0);
  });

  it('remembers a weight sort saved before there were directions as heaviest first', async () => {
    await order('/pack?sort=weight&dir=asc');
    const sid = await t.conn.val<string>("SELECT sid FROM qm_sessions WHERE data LIKE '%pack_sort%'");
    const data = JSON.parse(String(await t.conn.val('SELECT data FROM qm_sessions WHERE sid = ?', [sid])));
    delete data.pack_dir;
    await t.conn.run('UPDATE qm_sessions SET data = ? WHERE sid = ?', [JSON.stringify(data), sid]);
    expect(await order()).toEqual(['Sling bullet', 'Ruby', 'Abacus']);
  });

  it("can't pin someone else's stack", async () => {
    await dm.post('/dm/party', { name: 'Cora', username: 'cora', password: 'adventure' });
    const cora = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Cora'"));
    const theirs = (await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity) VALUES (?, ?, 1)', [cora, ruby])).insertId;
    expect(await pin(theirs, 1)).toContain('That item is no longer in your pack.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM pack_pins'))).toBe(0);
  });
});

describe('offering to sell', () => {
  it('offers some of a stack, leaving the rest to offer', async () => {
    expect(await packPost(`/pack/${stack}/sell`, { quantity: '2', price: '80 gp', player_note: 'Flawless' })).toContain(
      'Offered 2 × Ruby to your DM for 80 gp. Nothing leaves your pack until it’s sold.',
    );
    expect(await t.conn.one('SELECT quantity, asking_cp, status, player_note, notes FROM sales')).toEqual({
      quantity: 2,
      asking_cp: 8000,
      status: 'pending',
      player_note: 'Flawless',
      notes: 'cut',
    });
    const page = await player.get('/pack');
    expect(page.text).toContain(`max="1" value="1"`);
    expect(page.text).toContain('Waiting on DM');
    expect(await packPost(`/pack/${stack}/sell`, { quantity: '2', price: '1 gp' })).toContain('You can offer 1 Ruby.');
    await packPost(`/pack/${stack}/sell`, { quantity: '1', price: '1 gp' });
    expect((await player.get('/pack')).text).toContain('<span class="muted small">On offer</span>');
    expect(await packPost(`/pack/${stack}/sell`, { quantity: '1', price: '1 gp' })).toContain('All your Ruby are already on offer.');
  });

  it('wants a price, and a stack of their own', async () => {
    expect(await packPost(`/pack/${stack}/sell`, { quantity: '1', price: 'lots' })).toContain('Name your price, like “8 gp” or “1 gp 5 sp”.');
    await dm.post('/dm/party', { name: 'Sela' });
    const hers = (await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (2, ?, 1, '')", [ruby])).insertId;
    expect(await packPost(`/pack/${hers}/sell`, { quantity: '1', price: '1 gp' })).toContain('That item is no longer in your pack.');
  });

  it('withdraws an offer the DM hasn’t answered', async () => {
    await packPost(`/pack/${stack}/sell`, { quantity: '1', price: '60 gp' });
    const sale = Number(await t.conn.val('SELECT id FROM sales'));
    expect(await packPost(`/pack/sales/${sale}/withdraw`)).toContain('Withdrew your offer for the Ruby.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM sales'))).toBe(0);
  });

  describe('a counter-offer', () => {
    let sale: number;

    beforeEach(async () => {
      sale = (
        await t.conn.run(
          "INSERT INTO sales (character_id, item_id, notes, quantity, asking_cp, offer_cp, status, dm_note, created_at, countered_at) VALUES (?, ?, 'cut', 2, 9000, 6000, 'countered', 'Market’s flooded', '2026-01-01', '2026-01-02')",
          [bryn, ruby],
        )
      ).insertId;
    });

    it('shows on the pack, with the DM’s note', async () => {
      const page = await player.get('/pack');
      expect(page.text).toContain('Your DM offers <strong>60 gp</strong> for the lot.');
      expect(page.text).toContain('DM: “Market’s flooded”');
      expect(page.text).toContain('<span id="offer-badge" class="badge">1');
    });

    it('is accepted at the price the player saw', async () => {
      expect(await packPost(`/pack/sales/${sale}/accept`, { offer_cp: '6000' })).toContain('Sold 2 × Ruby for 60 gp.');
      expect(Number(await t.conn.val('SELECT coin_cp FROM characters WHERE id = ?', [bryn]))).toBe(7234);
      expect(Number(await t.conn.val('SELECT quantity FROM inventory'))).toBe(1);
      expect(await t.conn.one('SELECT status, sold_cp FROM sales')).toEqual({ status: 'sold', sold_cp: 6000 });
    });

    it('isn’t accepted after the DM changed it', async () => {
      await t.conn.run('UPDATE sales SET offer_cp = 5000');
      expect(await packPost(`/pack/sales/${sale}/accept`, { offer_cp: '6000' })).toContain('Your DM changed their offer to 50 gp. Take another look.');
      await t.conn.run("UPDATE sales SET status = 'rejected'");
      expect(await packPost(`/pack/sales/${sale}/accept`, { offer_cp: '5000' })).toContain('That counter-offer has been withdrawn or already settled.');
    });

    it('is declined, leaving the items in the pack', async () => {
      expect(await packPost(`/pack/sales/${sale}/decline`)).toContain('Turned down the offer for the Ruby. It stays in your pack.');
      expect(await t.conn.val('SELECT status FROM sales')).toBe('declined');
      expect(await packPost(`/pack/sales/${sale}/decline`)).toContain('That counter-offer has been withdrawn or already settled.');
      expect(await packPost(`/pack/sales/${sale}/withdraw`)).toContain('Your DM has already answered that offer.');
    });
  });
});

describe('using things up', () => {
  const step = (id: number, delta: number) => hxPost(player, `/pack/${id}/qty`, { delta: String(delta) });
  const log = () => t.conn.all("SELECT item_name, actor_name, action, quantity FROM inventory_log WHERE action = 'adjust' ORDER BY id");

  it('takes one away and puts one back, redrawing the row and the total', async () => {
    expect((await player.get('/pack')).text).toContain(`data-step-key="pack-${ruby}-cut" data-step-url="/pack/${stack}/qty"`);
    let res = await step(stack, -1);
    expect(res.status).toBe(200);
    expect(res.text).toContain(`<tr id="pack-row-${stack}">`);
    expect(res.text).toContain('<output data-count="2">2</output>');
    expect(res.text).toContain('max="2" value="2"');
    expect(res.text).toContain('id="carried" class="muted right" style="margin:0" hx-swap-oob="true"');
    expect(res.text).toContain('<strong style="color:var(--ink)">1 lb</strong>');
    await step(stack, -1);
    res = await step(stack, 1);
    expect(res.text).toContain('<output data-count="2">2</output>');
    expect(Number(await t.conn.val('SELECT quantity FROM inventory WHERE id = ?', [stack]))).toBe(2);
    expect(await log()).toEqual([
      { item_name: 'Ruby', actor_name: 'bryn', action: 'adjust', quantity: -2 },
      { item_name: 'Ruby', actor_name: 'bryn', action: 'adjust', quantity: 1 },
    ]);
  });

  it('uses the last one, which can still be put back with its notes', async () => {
    const notes = `cut "fine" & <clear>`;
    await t.conn.run('UPDATE inventory SET quantity = 1, notes = ? WHERE id = ?', [notes, stack]);
    let res = await step(stack, -1);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory'))).toBe(0);
    expect(res.text).toContain('<output data-count="0">0</output>');
    expect(res.text).toContain('Used up');
    // − keeps its place for the keyboard, but asks for nothing.
    expect(res.text).toContain('aria-label="Use one Ruby" aria-disabled="true">−</button>');
    // The key stays the item's, so taps made on the way carry over to the stack + brings back.
    const unescape = (v: string) => v.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&#039;', "'").replaceAll('&amp;', '&');
    const [, key, url, vals] = /data-step-key="([^"]*)" data-step-url="([^"]*)" data-step-vals="([^"]*)"/.exec(res.text)!;
    expect([unescape(key!), url]).toEqual([`pack-${ruby}-${notes}`, '/pack/put-back']);
    const form = JSON.parse(unescape(vals!));
    expect(form).toEqual({ item_id: ruby, notes });
    res = await hxPost(player, '/pack/put-back', { ...form, delta: '2' });
    expect(res.text).toContain('<output data-count="2">2</output>');
    expect(await t.conn.all('SELECT character_id, item_id, quantity, notes FROM inventory')).toEqual([{ character_id: bryn, item_id: ruby, quantity: 2, notes }]);
    for (const delta of ['', '-1', '0']) {
      expect(toastsOf(await hxPost(player, '/pack/put-back', { ...form, delta }))).toEqual([{ message: 'Put back a whole number of them.', kind: 'error' }]);
    }
  });

  it('puts back only what this character used up', async () => {
    const sword = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Vorpal sword', 1, 3, 100)")).insertId;
    for (const form of [{ item_id: sword, notes: '', delta: '1' }, { item_id: ruby, notes: 'uncut', delta: '1' }, { delta: '1' }]) {
      const res = await hxPost(player, '/pack/put-back', form);
      expect(res.headers['hx-redirect']).toBe('/pack');
      expect(toasts((await player.follow(res)).text)).toContain('You have none of those to put back.');
    }
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory'))).toBe(1);
  });

  it('doesn’t put back what the DM took away, or what went elsewhere since', async () => {
    const refused = async () => {
      const res = await hxPost(player, '/pack/put-back', { item_id: ruby, notes: 'cut', delta: '1' });
      expect(toasts((await player.follow(res)).text)).toContain('You have none of those to put back.');
    };
    // Bryn uses two and the DM takes the last with their own −.
    await step(stack, -1);
    await step(stack, -1);
    await hxPost(dm, `/dm/inv/${stack}/qty`, { delta: '-1' });
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory'))).toBe(0);
    await refused();
    // Bryn uses one and hands the other over.
    const again = (await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 2, 'cut')", [bryn, ruby])).insertId;
    await step(again, -1);
    await dm.post('/dm/party', { name: 'Sela', username: 'sela', password: 'adventure' });
    await packPost(`/pack/${again}/give`, { to: String(await t.conn.val("SELECT id FROM characters WHERE name = 'Sela'")), quantity: '1' });
    await refused();
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM inventory WHERE character_id = ?', [bryn]))).toBe(0);
  });

  it('puts one more back when the pack has some again', async () => {
    const res = await hxPost(player, '/pack/put-back', { item_id: ruby, notes: 'cut', delta: '1' });
    expect(res.text).toContain(`<tr id="pack-row-${stack}">`);
    expect(res.text).toContain('<output data-count="4">4</output>');
  });

  it('takes several taps as one change, and no more than there are', async () => {
    let res = await step(stack, -2);
    expect(res.text).toContain('<output data-count="1">1</output>');
    res = await step(stack, 5);
    expect(res.text).toContain('<output data-count="6">6</output>');
    expect(toasts((await player.follow(await step(stack, -7))).text)).toContain('You can use up to 6 × Ruby.');
    expect(await log()).toEqual([
      { item_name: 'Ruby', actor_name: 'bryn', action: 'adjust', quantity: -2 },
      { item_name: 'Ruby', actor_name: 'bryn', action: 'adjust', quantity: 5 },
    ]);
  });

  it('refuses a change that isn’t a whole number', async () => {
    for (const form of [{}, { delta: 'abc' }, { delta: '0' }, { delta: '1.5' }, { delta: '2000' }]) {
      expect(toastsOf(await hxPost(player, `/pack/${stack}/qty`, form))).toEqual([{ message: 'Change the count by a whole number.', kind: 'error' }]);
    }
    expect(Number(await t.conn.val('SELECT quantity FROM inventory WHERE id = ?', [stack]))).toBe(3);
  });

  it('keeps what is on offer, and leaves other packs alone', async () => {
    await packPost(`/pack/${stack}/sell`, { quantity: '2', price: '60 gp' });
    const used = await step(stack, -1);
    expect(used.text).toContain('<output data-count="2">2</output>');
    expect(used.text).toContain('data-step-min="2"');
    expect(used.text).toContain('aria-label="Use one Ruby" aria-disabled="true">−</button>');
    const refused = await step(stack, -1);
    expect(toasts((await player.follow(refused)).text)).toContain('All your Ruby are on offer to sell.');
    await dm.post('/dm/party', { name: 'Sela' });
    const hers = (await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (2, ?, 1, '')", [ruby])).insertId;
    expect(toasts((await player.follow(await step(hers, -1))).text)).toContain('That item is no longer in your pack.');
    expect(await t.conn.all('SELECT quantity FROM inventory ORDER BY id')).toEqual([{ quantity: 2 }, { quantity: 1 }]);
  });
});

describe('bundles of ammunition', () => {
  let arrows: number;
  let quiver: number;

  beforeEach(async () => {
    arrows = (
      await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp, description) VALUES ('5e', 'Arrows (20)', (SELECT id FROM categories WHERE slug = 'ammunition'), 1, 100, 'Pointy.')")
    ).insertId;
    await t.conn.run("INSERT INTO item_tags (item_id, tag) VALUES (?, 'ranged')", [arrows]);
    quiver = (await t.conn.run("INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 2, 'silvered')", [bryn, arrows])).insertId;
  });

  const pack = () =>
    t.conn.all('SELECT i.name, inv.quantity, inv.notes FROM inventory inv JOIN items i ON i.id = inv.item_id WHERE inv.item_id <> ? ORDER BY inv.id', [ruby]);

  it('knows a bundle by its name', () => {
    expect(bundleOf({ name: 'Arrows (20)', category_slug: 'ammunition' })).toEqual({ single: 'Arrows', size: 20 });
    expect(bundleOf({ name: 'Shuriken (5)', category_slug: 'weapon' })).toEqual({ single: 'Shuriken', size: 5 });
    for (const name of ['Arrows', 'Arrows (1)', 'Arrows (0)', '(20)', 'Arrows (20 ft)']) {
      expect(bundleOf({ name, category_slug: 'ammunition' })).toBeNull();
    }
    // A number after anything else may be its charges or its level.
    expect(bundleOf({ name: 'Wand of fireballs (7)', category_slug: 'magic' })).toBeNull();
  });

  it('offers Unpack rather than −, which would use all 20', async () => {
    const page = (await player.get('/pack')).text;
    expect(page).toContain(`action="/pack/${quiver}/unpack"`);
    expect(page).not.toContain('aria-label="Use one Arrows (20)"');
  });

  it('keeps a pinned bundle pinned once unpacked', async () => {
    await packPost(`/pack/${quiver}/pin`, { pinned: 1 });
    await packPost(`/pack/${quiver}/unpack`);
    const single = Number(await t.conn.val("SELECT id FROM items WHERE name = 'Arrows'"));
    expect(await t.conn.all('SELECT item_id, notes FROM pack_pins')).toEqual([{ item_id: single, notes: 'silvered' }]);
    expect((await player.get('/pack')).text).toMatch(/<tr id="pack-row-\d+" class="pinned">\s*<td><div class="item-line">[\s\S]*?Arrows<\/div>/);
  });

  it('unpacks the bundles a pack held from before, sharing out their price and weight', async () => {
    expect(await packPost(`/pack/${quiver}/unpack`)).toContain('Unpacked 2 × Arrows (20): 40 × Arrows to use one at a time.');
    expect(await pack()).toEqual([{ name: 'Arrows', quantity: 40, notes: 'silvered' }]);
    expect(
      await t.conn.one("SELECT i.ruleset, i.weight, i.price_cp, i.description, c.slug, t.tag FROM items i JOIN categories c ON c.id = i.category_id JOIN item_tags t ON t.item_id = i.id WHERE i.name = 'Arrows'"),
    ).toEqual({ ruleset: '5e', weight: 0.05, price_cp: 5, description: 'Pointy.', slug: 'ammunition', tag: 'ranged' });
    expect(await t.conn.all("SELECT item_name, quantity, detail FROM inventory_log WHERE action = 'unpack' ORDER BY id")).toEqual([
      { item_name: 'Arrows (20)', quantity: -2, detail: 'Into 40 × Arrows' },
      { item_name: 'Arrows', quantity: 40, detail: 'From 2 × Arrows (20)' },
    ]);
    expect((await player.get('/history')).text).toContain('Unpacked');

    // One arrow is one arrow.
    const loose = Number(await t.conn.val("SELECT inv.id FROM inventory inv JOIN items i ON i.id = inv.item_id WHERE i.name = 'Arrows'"));
    expect((await hxPost(player, `/pack/${loose}/qty`, { delta: '-1' })).text).toContain('<output data-count="39">39</output>');
    expect(await pack()).toEqual([{ name: 'Arrows', quantity: 39, notes: 'silvered' }]);
  });

  it('rounds a share to what the catalog holds, but never to nothing', async () => {
    await t.conn.run("UPDATE items SET weight = 1.5, price_cp = 4 WHERE id = ?", [arrows]);
    await packPost(`/pack/${quiver}/unpack`);
    expect(await t.conn.one("SELECT weight, price_cp FROM items WHERE name = 'Arrows'")).toEqual({ weight: 0.08, price_cp: 1 });
  });

  it('uses the single item the catalog already has, unless it’s a service', async () => {
    const own = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'arrows', 3, 0.1, 7)")).insertId;
    await t.conn.run("UPDATE items SET category_id = (SELECT id FROM categories WHERE slug = 'service') WHERE id = ?", [own]);
    expect(await packPost(`/pack/${quiver}/unpack`)).toContain('Arrows is a service in the catalog, so the Arrows (20) can’t be unpacked.');
    expect(await pack()).toEqual([{ name: 'Arrows (20)', quantity: 2, notes: 'silvered' }]);
    await t.conn.run('UPDATE items SET category_id = 3 WHERE id = ?', [own]);
    expect(await packPost(`/pack/${quiver}/unpack`)).toContain('Unpacked 2 × Arrows (20): 40 × arrows to use one at a time.');
    expect(await t.conn.one('SELECT weight, price_cp FROM items WHERE id = ?', [own])).toEqual({ weight: 0.1, price_cp: 7 });
  });

  it('leaves bundles on offer shut, and refuses what isn’t a bundle', async () => {
    expect(await packPost(`/pack/${stack}/unpack`)).toContain('Ruby doesn’t come in a bundle.');
    await packPost(`/pack/${quiver}/sell`, { quantity: '2', price: '1 gp' });
    expect((await player.get('/pack')).text).not.toContain('/unpack"');
    expect(await packPost(`/pack/${quiver}/unpack`)).toContain('All of those are on offer to sell.');
    expect(await pack()).toEqual([{ name: 'Arrows (20)', quantity: 2, notes: 'silvered' }]);
    expect(await t.conn.val("SELECT 1 FROM items WHERE name = 'Arrows'")).toBeNull();
  });

  it('go in a pack or the stash as their single pieces, and the history says what they came as', async () => {
    await t.conn.run('DELETE FROM inventory WHERE id = ?', [quiver]);
    const log = () => t.conn.all('SELECT action, item_name, quantity, detail FROM inventory_log ORDER BY id');

    // The DM gives some.
    const given = await hxPost(dm, `/dm/inventory/${bryn}/give`, { item: 'Arrows (20)', quantity: '2' }, { 'HX-Target': 'tbody#inv-body' });
    expect(toastsOf(given)[0]!.message).toBe('Gave 40 × Arrows to Bryn.');
    expect(await pack()).toEqual([{ name: 'Arrows', quantity: 40, notes: '' }]);
    expect(await log()).toEqual([{ action: 'give', item_name: 'Arrows', quantity: 40, detail: 'As 2 × Arrows (20)' }]);

    // Bryn buys some more, and they join the same stack.
    const store = (await t.conn.run("INSERT INTO stores (campaign_id, name, kind, is_open, created_at) VALUES (1, 'The Fletcher', 'Bows', 1, '2026-01-01 00:00:00')")).insertId;
    await t.conn.run("INSERT INTO store_stock (store_id, item_id, notes, price_cp, quantity) VALUES (?, ?, '', 100, NULL)", [store, arrows]);
    const cart = (
      await t.conn.run("INSERT INTO carts (character_id, store_id, status, created_at, submitted_at) VALUES (?, ?, 'submitted', '2026-01-01', '2026-01-01')", [bryn, store])
    ).insertId;
    await t.conn.run("INSERT INTO cart_items (cart_id, item_id, notes, quantity, unit_price_cp) VALUES (?, ?, '', 1, 80)", [cart, arrows]);
    await t.conn.run('UPDATE cart_items SET list_price_cp = 100');
    const seen = JSON.parse(/hx-vals='([^']*)'/.exec((await dm.get('/dm/carts')).text)![1]!.replaceAll('&quot;', '"')).seen;
    expect(toastsOf(await hxPost(dm, `/dm/carts/${cart}/approve`, { seen }))[0]!.message).toBe('Approved. Bryn paid 8 sp.');
    expect(await pack()).toEqual([{ name: 'Arrows', quantity: 60, notes: '' }]);
    expect((await log()).filter((e) => e.action === 'purchase' && e.item_name)).toEqual([
      { action: 'purchase', item_name: 'Arrows', quantity: 20, detail: 'Bought at The Fletcher, as 1 × Arrows (20), for 8 sp each (listed at 1 gp)' },
    ]);

    // The party stash, too.
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    await dm.get('/dm/party-stash');
    expect(toastsOf(await hxPost(dm, '/dm/party-stash/give', { item: 'arrows (20)', quantity: '1' }))[0]!.message).toBe('Put 20 × Arrows in the party stash.');
    expect(await t.conn.all('SELECT i.name, pi.quantity FROM party_items pi JOIN items i ON i.id = pi.item_id')).toEqual([{ name: 'Arrows', quantity: 20 }]);
    expect(await t.conn.val("SELECT COUNT(*) FROM items WHERE name = 'Arrows'")).toBe(1);
  });
});

describe('the party stash', () => {
  it('is only there while the party shares a purse', async () => {
    expect(await packPost(`/pack/${stack}/stash`, { quantity: '1' })).toContain('Your party doesn’t share a stash.');
  });

  it('takes things from the pack, keeping those on offer, and gives them back', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 500');
    await packPost(`/pack/${stack}/sell`, { quantity: '1', price: '60 gp' });
    let page = await player.get('/pack');
    expect(page.text).toContain('Party purse');
    expect(page.text).toContain('The party stash is empty.');
    expect(await packPost(`/pack/${stack}/stash`, { quantity: '3' })).toContain('Pick 1 to 2.');
    expect(await packPost(`/pack/${stack}/stash`, { quantity: '2' })).toContain('Put 2 × Ruby in the party stash.');
    expect(Number(await t.conn.val('SELECT quantity FROM inventory'))).toBe(1);
    const stashed = Number(await t.conn.val('SELECT id FROM party_items'));
    page = await player.get('/pack');
    expect(page.text).toContain(`action="/pack/stash/${stashed}/take"`);
    expect(await packPost(`/pack/stash/${stashed}/take`, { quantity: '1' })).toContain('Took 1 × Ruby from the party stash.');
    expect(await packPost(`/pack/stash/${stashed}/take`, { quantity: '1' })).toContain('Took 1 × Ruby from the party stash.');
    expect(await packPost(`/pack/stash/${stashed}/take`, { quantity: '1' })).toContain('Someone has already taken that from the party stash.');
    expect(Number(await t.conn.val('SELECT quantity FROM inventory'))).toBe(3);
  });
});

describe('giving to someone in the party', () => {
  let sela: number;

  beforeEach(async () => {
    await dm.post('/dm/party', { name: 'Sela', username: 'sela', password: 'adventure' });
    sela = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Sela'"));
  });

  it('offers the other players, not NPCs, and no one while you travel alone', async () => {
    await dm.post('/dm/party', { name: 'Pip', username: '', password: '' });
    expect(await t.conn.val("SELECT user_id FROM characters WHERE name = 'Pip'")).toBeNull();
    const page = await player.get('/pack');
    expect(page.text).toContain(`action="/pack/${stack}/give"`);
    expect(page.text).toContain('<option value="">Choose…</option>');
    expect(page.text).toContain(`<option value="${sela}">Sela</option>`);
    expect(page.text).not.toContain('>Pip</option>');
    expect(page.text).not.toContain(`<option value="${bryn}">Bryn</option>`);
    await t.conn.run('DELETE FROM characters WHERE id = ?', [sela]);
    expect((await player.get('/pack')).text).not.toContain('/give"');
  });

  it('hands some of a stack over, stacking onto theirs and logging both sides', async () => {
    await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 1, ?)', [sela, ruby, 'cut']);
    expect(await packPost(`/pack/${stack}/give`, { to: String(sela), quantity: '2' })).toContain('Gave 2 × Ruby to Sela.');
    expect(await t.conn.all('SELECT character_id, quantity, notes FROM inventory ORDER BY character_id')).toEqual([
      { character_id: bryn, quantity: 1, notes: 'cut' },
      { character_id: sela, quantity: 3, notes: 'cut' },
    ]);
    expect(await t.conn.all("SELECT character_name, actor_name, action, quantity, detail FROM inventory_log WHERE action LIKE 'move%' ORDER BY id")).toEqual([
      { character_name: 'Bryn', actor_name: 'bryn', action: 'move_out', quantity: -2, detail: 'To Sela' },
      { character_name: 'Sela', actor_name: 'bryn', action: 'move_in', quantity: 2, detail: 'From Bryn' },
    ]);
    expect(await packPost(`/pack/${stack}/give`, { to: String(sela), quantity: '1' })).toContain('Gave 1 × Ruby to Sela.');
    expect(await t.conn.all('SELECT character_id, quantity FROM inventory')).toEqual([{ character_id: sela, quantity: 4 }]);
    expect(await packPost(`/pack/${stack}/give`, { to: String(sela), quantity: '1' })).toContain('That item is no longer in your pack.');
  });

  it('keeps what is on offer to sell', async () => {
    await packPost(`/pack/${stack}/sell`, { quantity: '2', price: '60 gp' });
    expect(await packPost(`/pack/${stack}/give`, { to: String(sela), quantity: '2' })).toContain('There’s only 1 that can go.');
    await packPost(`/pack/${stack}/sell`, { quantity: '1', price: '30 gp' });
    expect(await packPost(`/pack/${stack}/give`, { to: String(sela), quantity: '1' })).toContain('All of those are on offer to sell.');
    expect(Number(await t.conn.val('SELECT quantity FROM inventory WHERE id = ?', [stack]))).toBe(3);
  });

  it('refuses yourself, nobody, an NPC, another campaign and another pack’s stack', async () => {
    await dm.post('/dm/party', { name: 'Pip', username: '', password: '' });
    const pip = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Pip'"));
    expect(pip).toBeGreaterThan(0);
    const elsewhere = (await t.conn.run("INSERT INTO campaigns (owner_user_id, name, ruleset, created_at) VALUES (1, 'Other', '5e', '2026-01-01 00:00:00')")).insertId;
    const stranger = (await t.conn.run("INSERT INTO characters (campaign_id, name, created_at) VALUES (?, 'Stranger', '2026-01-01 00:00:00')", [elsewhere])).insertId;
    const selas = (await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 1, ?)', [sela, ruby, ''])).insertId;
    for (const [path, to, message] of [
      [`/pack/${stack}/give`, String(bryn), 'That’s already in your pack.'],
      [`/pack/${stack}/give`, '', 'Pick who should get it.'],
      [`/pack/${stack}/give`, String(pip), 'Pick who should get it.'],
      [`/pack/${stack}/give`, String(stranger), 'Pick who should get it.'],
      [`/pack/${selas}/give`, String(bryn), 'That item is no longer in your pack.'],
    ] as const) {
      expect(await packPost(path, { to, quantity: '1' })).toContain(message);
    }
    expect(await t.conn.all('SELECT character_id, quantity FROM inventory ORDER BY id')).toEqual([
      { character_id: bryn, quantity: 3 },
      { character_id: sela, quantity: 1 },
    ]);
  });
});
