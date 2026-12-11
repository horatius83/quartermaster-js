import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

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
    ]) {
      expect(await packPost(path, { to, quantity: '1' })).toContain(message);
    }
    expect(await t.conn.all('SELECT character_id, quantity FROM inventory ORDER BY id')).toEqual([
      { character_id: bryn, quantity: 3 },
      { character_id: sela, quantity: 1 },
    ]);
  });
});
