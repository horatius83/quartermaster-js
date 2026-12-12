import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;
let sale: number;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  await t.conn.run('UPDATE characters SET coin_cp = 1000 WHERE id = ?', [bryn]);
  const gem = (await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Ruby', 8, 0, 5000)")).insertId;
  await t.conn.run('INSERT INTO inventory (character_id, item_id, quantity, notes) VALUES (?, ?, 3, ?)', [bryn, gem, 'cut']);
  sale = (
    await t.conn.run(
      "INSERT INTO sales (character_id, item_id, notes, quantity, asking_cp, player_note, created_at) VALUES (?, ?, 'cut', 2, 9000, 'Flawless', '2026-01-01 00:00:00')",
      [bryn, gem],
    )
  ).insertId;
});

describe('offers to sell', () => {
  it('lists the offers waiting, with the purse after the asking price', async () => {
    const page = await dm.get('/dm/sales');
    expect(page.status).toBe(200);
    expect(page.text).toContain('wants to sell · sent');
    expect(page.text).toContain('50 gp each in the catalog');
    expect(page.text).toContain('“Flawless”');
    expect(page.text).toContain('Purse: 10 gp → 100 gp at the asking price.');
    expect(page.text).toContain('Accept 90 gp</button>');
    expect(page.text).toContain('<span id="sale-badge" class="badge">1</span>');
  });

  it('says when nothing waits', async () => {
    await t.conn.run('DELETE FROM sales');
    expect((await dm.get('/dm/sales')).text).toContain('No offers are waiting.');
  });

  it('accepts: takes the items, pays the purse and logs both', async () => {
    const res = await hxPost(dm, `/dm/sales/${sale}/accept`);
    expect(toastsOf(res)).toEqual([{ message: 'Bought 2 × Ruby from Bryn for 90 gp.', kind: 'ok' }]);
    expect(res.text).toContain('<span class="status status-sold">Sold</span>');
    expect(res.text).toContain('<span id="sale-badge" class="badge badge-empty" hx-swap-oob="true"></span>');
    expect(Number(await t.conn.val('SELECT coin_cp FROM characters'))).toBe(10000);
    expect(Number(await t.conn.val('SELECT quantity FROM inventory'))).toBe(1);
    expect(await t.conn.one('SELECT status, sold_cp FROM sales')).toEqual({ status: 'sold', sold_cp: 9000 });
    expect(await t.conn.all('SELECT action, item_name, notes, quantity, coin_cp, detail FROM inventory_log ORDER BY id')).toEqual([
      { action: 'sell', item_name: 'Ruby', notes: 'cut', quantity: -2, coin_cp: 0, detail: 'Sold for 90 gp' },
      { action: 'sell', item_name: '', notes: '', quantity: 0, coin_cp: 9000, detail: 'For 2 × Ruby' },
    ]);
    expect(toastsOf(await hxPost(dm, `/dm/sales/${sale}/accept`))[0]!.message).toBe('That offer has already been settled.');
    // Without htmx (scripts off), the refusal is an error page with its message.
    const plain = await dm.post(`/dm/sales/${sale}/accept`);
    expect(plain.status).toBe(400);
    expect(plain.text).toContain('That offer has already been settled.');
  });

  it('pays into the party purse while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 0');
    await hxPost(dm, `/dm/sales/${sale}/accept`);
    expect(Number(await t.conn.val('SELECT purse_cp FROM campaigns'))).toBe(9000);
    expect(await t.conn.val('SELECT detail FROM inventory_log WHERE party = 1')).toBe('For 2 × Ruby, sold by Bryn');
  });

  it('won’t buy what the pack no longer holds', async () => {
    await t.conn.run('UPDATE inventory SET quantity = 1');
    expect((await dm.get('/dm/sales')).text).toContain('Only 1 left in the pack');
    expect(toastsOf(await hxPost(dm, `/dm/sales/${sale}/accept`))[0]!.message).toBe('Bryn has only 1 × Ruby left, not 2.');
    await t.conn.run('DELETE FROM inventory');
    expect(toastsOf(await hxPost(dm, `/dm/sales/${sale}/accept`))[0]!.message).toBe('Bryn no longer has the Ruby.');
  });

  it('counters, changes the counter, and can still accept the asking price', async () => {
    let res = await hxPost(dm, `/dm/sales/${sale}/counter`, { offer: '60 gp', dm_note: 'Market’s flooded' });
    expect(toastsOf(res)).toEqual([{ message: 'Offered Bryn 60 gp for the Ruby.', kind: 'ok' }]);
    expect(res.text).toContain('Waiting on the player to accept or decline.');
    expect(res.text).toContain('Change counter-offer');
    expect(res.text).toContain('Withdraw and reject');
    expect(await t.conn.one('SELECT status, offer_cp, dm_note FROM sales')).toEqual({ status: 'countered', offer_cp: 6000, dm_note: 'Market’s flooded' });
    expect((await dm.get('/dm/sales')).text).toContain('Waiting on the player');

    res = await hxPost(dm, `/dm/sales/${sale}/counter`, { offer: '70 gp' });
    expect(Number(await t.conn.val('SELECT offer_cp FROM sales'))).toBe(7000);
    res = await hxPost(dm, `/dm/sales/${sale}/accept`);
    expect(await t.conn.one('SELECT status, sold_cp FROM sales')).toEqual({ status: 'sold', sold_cp: 9000 });
    expect(res.text).toContain('Sold for');
  });

  it('refuses a counter-offer it can’t read', async () => {
    for (const offer of ['', '0 gp', 'lots']) {
      expect(toastsOf(await hxPost(dm, `/dm/sales/${sale}/counter`, { offer }))[0]!.message).toBe('Name your counter-offer, like “6 gp” or “4 gp 5 sp”.');
    }
  });

  it('rejects, leaving the items in the pack', async () => {
    const res = await hxPost(dm, `/dm/sales/${sale}/reject`, { dm_note: 'Fakes' });
    expect(toastsOf(res)).toEqual([{ message: 'Rejected Bryn’s offer for the Ruby.', kind: 'ok' }]);
    expect(res.text).toContain('Your note: “Fakes”');
    expect(Number(await t.conn.val('SELECT quantity FROM inventory'))).toBe(3);
    expect(toastsOf(await hxPost(dm, `/dm/sales/${sale}/counter`, { offer: '5 gp' }))[0]!.message).toBe('That offer has already been settled.');
    expect((await dm.get('/dm/sales')).text).toContain('Recently settled');
  });

  it('can’t reach another campaign’s offer', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' });
    expect(toastsOf(await hxPost(dm, `/dm/sales/${sale}/accept`))[0]!.message).toBe('No such offer.');
  });
});
