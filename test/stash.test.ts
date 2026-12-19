import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;

async function stashRowId(name: string): Promise<number> {
  return Number(await t.conn.val('SELECT pi.id FROM party_items pi JOIN items i ON i.id = pi.item_id WHERE i.name = ?', [name]));
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn' });
  await dm.post('/dm/party', { name: 'Sela' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Torch', 5, 1, 1)");
});

describe('the party stash page', () => {
  it('sends a campaign without a shared purse to Campaigns', async () => {
    const res = await dm.get('/dm/party-stash');
    expect(res.headers.location).toBe('/dm/campaigns');
    expect(toasts((await dm.follow(res)).text)).toContain('This campaign doesn’t share a party purse. Turn it on under Campaigns.');
  });

  it('shows the purse, the give form and the stash while the purse is shared', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 1234');
    const page = await dm.get('/dm/party-stash');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h1 class="page-title">Party Stash</h1>');
    expect(page.text).toContain('<a class="pill" href="/dm/party-stash" aria-current="page">Party stash</a>');
    expect(page.text).toContain('<form id="party-purse"');
    expect(page.text).toContain('name="coin_was" value="1234"');
    expect(page.text).toContain('Add to the stash');
    expect(page.text).toContain('The party stash is empty.');
  });

  it('stays while the stash holds something after sharing stops, without the purse or the give form', async () => {
    await t.conn.run("INSERT INTO party_items (campaign_id, item_id, quantity, notes) VALUES (1, 1, 4, '')");
    const page = await dm.get('/dm/party-stash');
    expect(page.status).toBe(200);
    expect(page.text).toContain('This campaign no longer shares a purse');
    expect(page.text).not.toContain('party-purse');
    expect(page.text).not.toContain('give-form');
    expect(page.text).toContain('<summary>Give to…</summary>');
    expect(page.text).not.toContain('<option value="party">');
  });
});

describe('the party purse and stash', () => {
  beforeEach(async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1, purse_cp = 500');
    await dm.get('/dm/party-stash');
  });

  it('saves the purse, applying only the change', async () => {
    await t.conn.run('UPDATE campaigns SET purse_cp = 600'); // a sale paid in after the page was drawn
    const res = await hxPost(dm, '/dm/party-stash/purse', { coin_was: '500', gp: '10', sp: '0', cp: '0' });
    expect(toastsOf(res)).toEqual([{ message: 'Saved the party purse: 11 gp.', kind: 'ok' }]);
    expect(res.text).toContain('name="coin_was" value="1100"');
    expect(await t.conn.one("SELECT party, coin_cp FROM inventory_log WHERE action = 'coin'")).toEqual({ party: 1, coin_cp: 500 });
  });

  it('refuses to save the purse once sharing has stopped', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 0');
    const res = await hxPost(dm, '/dm/party-stash/purse', { coin_was: '500', gp: '10', sp: '0', cp: '0' });
    expect(toastsOf(res)).toEqual([{ message: 'This campaign no longer shares a party purse.', kind: 'error' }]);
    const give = await hxPost(dm, '/dm/party-stash/give', { item: 'Torch' });
    expect(toastsOf(give)).toEqual([{ message: 'This campaign doesn’t share a party purse.', kind: 'error' }]);
  });

  it('adds to the stash, stacking, and logs it on the party', async () => {
    await hxPost(dm, '/dm/party-stash/give', { item: 'torch', quantity: '3' });
    const res = await hxPost(dm, '/dm/party-stash/give', { item: 'Torch', quantity: '2' });
    expect(toastsOf(res)).toEqual([{ message: 'Put 2 × Torch in the party stash.', kind: 'ok' }]);
    expect(JSON.parse(res.headers['hx-trigger']!)['qm-reset']).toEqual({ form: '#give-form' });
    expect(res.text).toMatch(/^<tbody id="inv-body">/);
    expect(res.text).toContain('<output data-count="5">5</output>');
    expect(res.text).toMatch(/<tr id="stash-row-\d+">/);
    expect(await t.conn.all('SELECT quantity FROM party_items')).toEqual([{ quantity: 5 }]);
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM inventory_log WHERE action = 'give' AND party = 1"))).toBe(2);
  });

  describe('a stash stack', () => {
    let torch: number;

    beforeEach(async () => {
      await hxPost(dm, '/dm/party-stash/give', { item: 'Torch', quantity: '2' });
      torch = await stashRowId('Torch');
    });

    it('steps up and down, and goes at zero', async () => {
      let res = await hxPost(dm, `/dm/stash/${torch}/qty`, { delta: '1' });
      expect(res.text).toMatch(new RegExp(`^<tr id="stash-row-${torch}">`));
      expect(res.text).toContain('<output data-count="3">3</output>');
      res = await hxPost(dm, `/dm/stash/${torch}/qty`, { delta: '-2' });
      expect(res.text).toContain('<output data-count="1">1</output>');
      // Taking more than there are empties the stack, and the history says how many went.
      res = await hxPost(dm, `/dm/stash/${torch}/qty`, { delta: '-5' });
      expect(res.text).toBe('');
      expect(await t.conn.all("SELECT quantity FROM inventory_log WHERE action = 'adjust' ORDER BY id")).toEqual([{ quantity: 1 }, { quantity: -3 }]);
      expect(Number(await t.conn.val('SELECT COUNT(*) FROM party_items'))).toBe(0);
    });

    it('is removed whole', async () => {
      const res = await hxPost(dm, `/dm/stash/${torch}/delete`);
      expect(toastsOf(res)).toEqual([{ message: 'Removed Torch from the party stash.', kind: 'ok' }]);
      expect(await t.conn.one("SELECT party, quantity FROM inventory_log WHERE action = 'remove'")).toEqual({ party: 1, quantity: -2 });
    });

    it('is handed to a character, logged on both sides', async () => {
      const res = await hxPost(dm, `/dm/stash/${torch}/move`, { to: String(bryn) });
      expect(toastsOf(res)).toEqual([{ message: 'Gave 2 × Torch to Bryn.', kind: 'ok' }]);
      expect(res.text).toBe('');
      expect(await t.conn.all('SELECT character_id, quantity FROM inventory')).toEqual([{ character_id: bryn, quantity: 2 }]);
      expect(await t.conn.all("SELECT party, character_name, quantity, detail FROM inventory_log WHERE action LIKE 'move%' ORDER BY id")).toEqual([
        { party: 1, character_name: '', quantity: -2, detail: 'To Bryn' },
        { party: 0, character_name: 'Bryn', quantity: 2, detail: 'From the party stash' },
      ]);
    });

    it('refuses nobody, and a stack that’s gone', async () => {
      let res = await hxPost(dm, `/dm/stash/${torch}/move`, { to: '999' });
      expect(toastsOf(res)).toEqual([{ message: 'Pick who should receive it.', kind: 'error' }]);
      await t.conn.run('DELETE FROM party_items');
      res = await hxPost(dm, `/dm/stash/${torch}/qty`, { delta: '1' });
      expect(toastsOf(res)).toEqual([{ message: 'That item is no longer in the party stash.', kind: 'error' }]);
    });

    it('can’t be reached from another campaign', async () => {
      await dm.post('/dm/campaigns', { name: 'Second' });
      const res = await hxPost(dm, `/dm/stash/${torch}/delete`);
      expect(toastsOf(res)).toEqual([{ message: 'That item is no longer in the party stash.', kind: 'error' }]);
    });
  });
});
