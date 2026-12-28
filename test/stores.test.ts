import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;
let sela: number;

async function makeStore(name = 'The Rusty Anvil'): Promise<number> {
  const res = await dm.post('/dm/stores', { name, kind: 'Smithy' });
  return Number(/\/dm\/stores\/(\d+)$/.exec(res.headers.location ?? '')![1]);
}

/** A cart of Bryn's at the store, holding one line of the item; open unless said otherwise. */
async function cartWith(storeId: number, itemId: number, notes = '', status = 'open', price = 1000): Promise<number> {
  const { insertId } = await t.conn.run("INSERT INTO carts (character_id, store_id, status, created_at) VALUES (?, ?, ?, '2026-01-01 00:00:00')", [
    bryn,
    storeId,
    status,
  ]);
  await t.conn.run('INSERT INTO cart_items (cart_id, item_id, notes, quantity, unit_price_cp) VALUES (?, ?, ?, 1, ?)', [insertId, itemId, notes, price]);
  return insertId;
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn' });
  await dm.post('/dm/party', { name: 'Sela' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  sela = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Sela'"));
  await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Longsword', 1, 3, 1500)");
  await dm.get('/dm/stores');
});

describe('the store list', () => {
  it('says there are none yet, then opens the first store A–Z', async () => {
    expect((await dm.get('/dm/stores')).text).toContain('No stores yet. Name your first one to start stocking shelves.');
    await makeStore('Zed’s');
    const apothecary = await makeStore('Apothecary');
    expect((await dm.get('/dm/stores')).headers.location).toBe(`/dm/stores/${apothecary}`);
  });

  it('opens a new store hidden, and keeps the kind when the name is missing', async () => {
    const res = await dm.post('/dm/stores', { name: 'The Rusty Anvil', kind: 'Smithy' });
    const page = await dm.follow(res);
    expect(toasts(page.text)).toContain('The Rusty Anvil is ready for stocking. It stays hidden from players until you open it.');
    expect(page.text).toContain('Smithy · 0 items · Hidden');
    expect(page.text).toMatch(/<input type="checkbox" id="store-open-box-\d+" name="is_open" value="1"\s/);

    const id = Number(/\/dm\/stores\/(\d+)$/.exec(res.headers.location!)![1]);
    const bad = await dm.post('/dm/stores', { name: '', kind: 'Tannery', from: String(id) });
    expect(bad.headers.location).toBe(`/dm/stores/${id}`);
    const back = await dm.follow(bad);
    expect(toasts(back.text)).toContain('Give the store a name.');
    expect(back.text).toContain('value="Tannery"');
  });

  it('only shows this campaign’s stores', async () => {
    const id = await makeStore();
    await dm.post('/dm/campaigns', { name: 'Second' });
    expect((await dm.get(`/dm/stores/${id}`)).status).toBe(404);
  });
});

describe('a store', () => {
  let store: number;

  beforeEach(async () => {
    store = await makeStore();
    await dm.get(`/dm/stores/${store}`);
  });

  it('opens and hides with its checkbox', async () => {
    let res = await hxPost(dm, `/dm/stores/${store}/toggle`, { is_open: '1' });
    expect(toastsOf(res)).toEqual([{ message: 'The Rusty Anvil is open for business.', kind: 'ok' }]);
    expect(res.text).toContain(`id="store-open-box-${store}" name="is_open" value="1" checked`);
    expect(Number(await t.conn.val('SELECT is_open FROM stores'))).toBe(1);
    // Ticked again from a page that was out of date: it stays open rather than flipping.
    res = await hxPost(dm, `/dm/stores/${store}/toggle`, { is_open: '1' });
    expect(Number(await t.conn.val('SELECT is_open FROM stores'))).toBe(1);
    // A cleared checkbox sends nothing.
    res = await hxPost(dm, `/dm/stores/${store}/toggle`);
    expect(toastsOf(res)).toEqual([{ message: 'The Rusty Anvil is now hidden from players.', kind: 'ok' }]);
    expect(res.text).not.toContain(' checked');
    expect(Number(await t.conn.val('SELECT is_open FROM stores'))).toBe(0);
  });

  it('saves its details, who shops there and what each pays, repricing open carts', async () => {
    await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', price: '10 gp' });
    const cart = await cartWith(store, 1, '', 'open', 1000);
    const res = await hxPost(
      dm,
      `/dm/stores/${store}`,
      `name=The+Anvil&kind=Forge&blurb=Hot&access_shown[]=${bryn}&access_shown[]=${sela}&access[]=${bryn}&pct[${bryn}]=120%25&pct[${sela}]=100`,
    );
    expect(res.headers['hx-redirect']).toBe(`/dm/stores/${store}`);
    expect(await t.conn.one('SELECT name, kind, blurb, restricted FROM stores')).toEqual({ name: 'The Anvil', kind: 'Forge', blurb: 'Hot', restricted: 1 });
    expect(await t.conn.all('SELECT character_id FROM store_access')).toEqual([{ character_id: bryn }]);
    expect(await t.conn.all('SELECT character_id, price_pct FROM store_prices')).toEqual([{ character_id: bryn, price_pct: 120 }]);
    expect(await t.conn.val('SELECT unit_price_cp FROM cart_items WHERE cart_id = ?', [cart])).toBe(1200);

    const page = await dm.get(`/dm/stores/${store}`);
    expect(toasts(page.text)).toContain('Store details saved.');
    expect(page.text).toContain(`<input class="input-sm pct-biased" style="width:72px" id="pct-${bryn}" name="pct[${bryn}]"`);
    expect(page.text).toMatch(new RegExp(`name="access\\[\\]" value="${sela}">`));
  });

  it('keeps a character the form didn’t show as they were', async () => {
    // A form drawn before Sela joined: it only showed Bryn, and unticked him.
    await hxPost(dm, `/dm/stores/${store}`, `name=The+Anvil&access_shown[]=${bryn}&pct[${bryn}]=100`);
    expect(await t.conn.all('SELECT character_id FROM store_access')).toEqual([{ character_id: sela }]);
  });

  it('warns when nobody can shop there, and refuses a bad percentage', async () => {
    await hxPost(dm, `/dm/stores/${store}`, `name=X&access_shown[]=${bryn}&access_shown[]=${sela}`);
    expect(toasts((await dm.get(`/dm/stores/${store}`)).text)).toContain('Saved. Nobody is ticked, so no one can shop here.');
    const res = await hxPost(dm, `/dm/stores/${store}`, `name=X&pct[${bryn}]=1001`);
    expect(toastsOf(res)).toEqual([
      { message: 'Write each character’s prices as a percentage from 0 to 1000, like 100 for the usual prices or 120 for a fifth more.', kind: 'error' },
    ]);
  });

  it('is deleted with its shelves', async () => {
    await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword' });
    const res = await hxPost(dm, `/dm/stores/${store}/delete`);
    expect(res.headers['hx-redirect']).toBe('/dm/stores');
    expect(toasts((await dm.get('/dm/stores')).text)).toContain('The Rusty Anvil has closed its doors for good.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM store_stock'))).toBe(0);
  });

  describe('copying to another campaign', () => {
    beforeEach(async () => {
      await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', quantity: '3' });
      await dm.post('/dm/campaigns', { name: 'Same System', ruleset: '5e' });
      await dm.post('/dm/campaigns', { name: 'Other System', ruleset: '3.5e' });
      await dm.post('/dm/campaigns/switch', { campaign_id: '1' });
    });

    it('takes the shelves to a campaign playing the same system', async () => {
      const page = await dm.get(`/dm/stores/${store}`);
      expect(page.text).toContain('Same System (5e, shelves too)');
      expect(page.text).toContain('Other System (3.5e, empty shelves)');
      const res = await dm.post(`/dm/stores/${store}/copy`, { campaign_id: '2' });
      expect(toasts((await dm.follow(res)).text)).toContain('Copied The Rusty Anvil to Same System, shelves and all. It’s hidden there until you open it.');
      expect(await t.conn.one('SELECT s.is_open, st.quantity FROM stores s JOIN store_stock st ON st.store_id = s.id WHERE s.campaign_id = 2')).toEqual({
        is_open: 0,
        quantity: 3,
      });
    });

    it('takes sales along with the shelves', async () => {
      await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', notes: '+1' });
      const [plain, magic] = (await t.conn.all('SELECT id FROM store_stock ORDER BY id')).map((r) => Number(r.id));
      await hxPost(dm, `/dm/stock/${plain}/sale`, { on_sale: '1', sale_price: '12 gp' });
      await dm.post(`/dm/stores/${store}/copy`, { campaign_id: '2' });
      expect(
        await t.conn.all(
          `SELECT st.notes, os.sale_price_cp FROM stock_on_sale os JOIN store_stock st ON st.id = os.stock_id
             JOIN stores s ON s.id = st.store_id WHERE s.campaign_id = 2`,
        ),
      ).toEqual([{ notes: '', sale_price_cp: 1200 }]);
      expect(await t.conn.all('SELECT stock_id FROM stock_on_sale WHERE stock_id IN (?, ?)', [plain, magic])).toEqual([{ stock_id: plain }]);
    });

    it('takes only the name to a campaign playing another system', async () => {
      const res = await dm.post(`/dm/stores/${store}/copy`, { campaign_id: '3' });
      expect(toasts((await dm.follow(res)).text)).toContain(
        'Other System plays 3.5e, so these shelves can’t go there. It has an empty The Rusty Anvil of its own now, hidden until you stock and open it.',
      );
      expect(Number(await t.conn.val('SELECT COUNT(*) FROM store_stock st JOIN stores s ON s.id = st.store_id WHERE s.campaign_id = 3'))).toBe(0);
    });

    it('refuses this campaign and other DMs’ campaigns', async () => {
      const res = await dm.post(`/dm/stores/${store}/copy`, { campaign_id: '1' });
      expect(toasts((await dm.follow(res)).text)).toContain('Pick another of your campaigns to copy the store to.');
    });
  });
});

describe('the shelves', () => {
  let store: number;

  beforeEach(async () => {
    store = await makeStore();
    await dm.get(`/dm/stores/${store}`);
  });

  it('stocks a catalog item at its price, or adds a new one, and updates a line already there', async () => {
    let res = await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'longsword', quantity: '' });
    expect(toastsOf(res)).toEqual([{ message: 'Stocked Longsword.', kind: 'ok' }]);
    expect(JSON.parse(res.headers['hx-trigger']!)['qm-reset']).toEqual({ form: '#stock-form' });
    expect(res.text).toMatch(/^<tbody id="stock-body">/);
    expect(res.text).toContain('value="15 gp"');

    res = await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', price: '12 gp', quantity: '4' });
    expect(toastsOf(res)).toEqual([{ message: 'Updated Longsword on the shelf.', kind: 'ok' }]);
    res = await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Spell scroll (1st level)', notes: 'Hunter’s Mark', price: '1 gp', category_id: '4' });
    expect(toastsOf(res)).toEqual([{ message: "Stocked Spell scroll (1st level) (Hunter's Mark).", kind: 'ok' }]);
    expect(await t.conn.all('SELECT i.name, st.notes, st.price_cp, st.quantity FROM store_stock st JOIN items i ON i.id = st.item_id ORDER BY st.id')).toEqual([
      { name: 'Longsword', notes: '', price_cp: 1200, quantity: 4 },
      { name: 'Spell scroll (1st level)', notes: "Hunter's Mark", price_cp: 100, quantity: null },
    ]);
  });

  it('refuses a missing item and a bad price', async () => {
    expect(toastsOf(await hxPost(dm, `/dm/stores/${store}/stock`, { item: '' }))).toEqual([{ message: 'Type the name of an item to stock.', kind: 'error' }]);
    expect(toastsOf(await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', price: 'lots' }))).toEqual([
      { message: 'Write prices like “15 gp”, “5 sp” or “1 gp 5 sp”.', kind: 'error' },
    ]);
  });

  it('suggests spells for a scroll’s notes', async () => {
    const res = await dm.get('/dm/stock/spells?item=Spell+scroll+(1st+level)&notes=hunter');
    expect(res.text).toBe(
      '<li role="option" class="suggest-opt" aria-selected="false" data-value="Hunter&#039;s Mark"><span class="suggest-name">Hunter’s Mark</span><span class="suggest-meta">1st level</span></li>',
    );
    expect((await dm.get('/dm/stock/spells?item=Longsword&notes=hunter')).text).toBe('');
    const many = await dm.get('/dm/stock/spells?item=Spell+scroll&notes=e');
    expect(many.text.match(/class="suggest-opt"/g)).toHaveLength(12);
    expect(many.text).toMatch(/<li class="suggest-foot" role="presentation">\d+ more fit\. Type more of the name to find it\.<\/li>$/);
  });

  describe('a shelf line', () => {
    let line: number;

    beforeEach(async () => {
      await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword' });
      line = Number(await t.conn.val('SELECT id FROM store_stock'));
    });

    it('saves its price and stock in place', async () => {
      const res = await hxPost(dm, `/dm/stock/${line}`, { notes: '', price: '9 gp 5 sp', quantity: '2' });
      expect(toastsOf(res)).toEqual([{ message: 'Saved Longsword: 9 gp 5 sp, 2 in stock.', kind: 'ok' }]);
      expect(res.text).toMatch(/^<tr>/);
      expect(res.text).toContain('value="9 gp 5 sp"');
      expect(toastsOf(await hxPost(dm, `/dm/stock/${line}`, { notes: '', price: 'free?', quantity: '' }))).toEqual([
        { message: 'Write prices like “15 gp”, “5 sp” or “1 gp 5 sp”.', kind: 'error' },
      ]);
    });

    it('changes its price in open carts too, at what each player pays, but not in sent ones', async () => {
      await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 120)', [store, bryn]);
      const open = await cartWith(store, 1, '', 'open', 1800);
      const sent = await cartWith(store, 1, '', 'submitted', 1800);
      const prices = async () => (await t.conn.all('SELECT unit_price_cp FROM cart_items WHERE cart_id IN (?, ?) ORDER BY cart_id', [open, sent])).map((r) => r.unit_price_cp);
      await hxPost(dm, `/dm/stock/${line}`, { notes: '', price: '20 gp', quantity: '' });
      expect(await prices()).toEqual([2400, 1800]);
      await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', price: '10 gp' });
      expect(await prices()).toEqual([1200, 1800]);
    });

    it('takes a line with new notes out of open carts, but not while a sent cart holds it', async () => {
      const sent = await cartWith(store, 1, '', 'submitted');
      let res = await hxPost(dm, `/dm/stock/${line}`, { notes: '+1', price: '15 gp', quantity: '' });
      expect(toastsOf(res)).toEqual([{ message: 'A cart waiting on you holds Longsword. Approve or decline it before changing the notes.', kind: 'error' }]);
      await t.conn.run("UPDATE carts SET status = 'open' WHERE id = ?", [sent]);
      res = await hxPost(dm, `/dm/stock/${line}`, { notes: '+1', price: '15 gp', quantity: '' });
      expect(toastsOf(res)).toEqual([{ message: 'Saved Longsword (+1): 15 gp, unlimited. Taken out of an open cart.', kind: 'ok' }]);
      expect(Number(await t.conn.val('SELECT COUNT(*) FROM cart_items'))).toBe(0);
    });

    it('won’t give two lines of an item the same notes', async () => {
      await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', notes: '+1' });
      const res = await hxPost(dm, `/dm/stock/${line}`, { notes: '+1', price: '15 gp', quantity: '' });
      expect(toastsOf(res)).toEqual([{ message: 'Longsword (+1) is already on the shelf.', kind: 'error' }]);
    });

    it('is seen by those ticked, dropping it from the others’ open carts', async () => {
      await cartWith(store, 1);
      let res = await hxPost(dm, `/dm/stock/${line}/viewers`, `viewers_shown[]=${bryn}&viewers_shown[]=${sela}&viewers[]=${sela}`);
      expect(toastsOf(res)).toEqual([{ message: 'Only Sela can see Longsword. Taken out of an open cart.', kind: 'ok' }]);
      expect(res.text).toMatch(/^<tr class="stock-restricted">/);
      expect(res.text).toContain('<details class="inline seen-by" open>');
      expect(await t.conn.all('SELECT character_id FROM stock_viewers')).toEqual([{ character_id: sela }]);

      res = await hxPost(dm, `/dm/stock/${line}/viewers`, `viewers_shown[]=${bryn}&viewers_shown[]=${sela}`);
      expect(toastsOf(res)).toEqual([{ message: 'Longsword is hidden from every player.', kind: 'ok' }]);
      res = await hxPost(dm, `/dm/stock/${line}/viewers`, `viewers_shown[]=${bryn}&viewers_shown[]=${sela}&viewers[]=${bryn}&viewers[]=${sela}`);
      expect(toastsOf(res)).toEqual([{ message: 'Everyone can see Longsword.', kind: 'ok' }]);
      expect(Number(await t.conn.val('SELECT restricted FROM store_stock'))).toBe(0);
    });

    describe('on sale', () => {
      const sale = (form: Record<string, unknown>) => hxPost(dm, `/dm/stock/${line}/sale`, form);
      const saleRows = () => t.conn.all('SELECT stock_id, sale_price_cp FROM stock_on_sale');

      it('goes on at its shelf price, takes a lower sale price, and comes off', async () => {
        expect((await dm.get(`/dm/stores/${store}`)).text).not.toContain('name="sale_price"');
        let res = await sale({ on_sale: '1' });
        expect(toastsOf(res)).toEqual([{ message: 'Longsword is on sale, at its shelf price.', kind: 'ok' }]);
        expect(res.text).toContain(`name="on_sale" value="1" checked`);
        expect(res.text).toContain('name="sale_price" placeholder="Sale price" value=""');
        expect(await saleRows()).toEqual([{ stock_id: line, sale_price_cp: null }]);

        res = await sale({ on_sale: '1', sale_price: '12 gp 5 sp' });
        expect(toastsOf(res)).toEqual([{ message: 'Longsword is on sale for 12 gp 5 sp.', kind: 'ok' }]);
        expect(res.text).toContain('value="12 gp 5 sp"');
        expect((await dm.get(`/dm/stores/${store}`)).text).toContain('value="12 gp 5 sp"');

        // The sale price is still in the form the checkbox posts.
        res = await sale({ sale_price: '12 gp 5 sp' });
        expect(toastsOf(res)).toEqual([{ message: 'Longsword is no longer on sale.', kind: 'ok' }]);
        expect(res.text).not.toContain('name="sale_price"');
        expect(await saleRows()).toEqual([]);
      });

      it('refuses a sale price that isn’t one, or isn’t lower', async () => {
        for (const price of ['20% off', '-5', '12 gp was 15 gp']) {
          expect(toastsOf(await sale({ on_sale: '1', sale_price: price }))).toEqual([{ message: 'Write prices like “15 gp”, “5 sp” or “1 gp 5 sp”.', kind: 'error' }]);
        }
        expect(toastsOf(await sale({ on_sale: '1', sale_price: '15 gp' }))).toEqual([
          { message: 'A sale price has to be lower than the shelf price, 15 gp.', kind: 'error' },
        ]);
        expect(await saleRows()).toEqual([]);
        await sale({ on_sale: '1', sale_price: '0' });
        expect(await saleRows()).toEqual([{ stock_id: line, sale_price_cp: 0 }]);
      });

      it('loses a sale price its shelf price no longer beats, but stays on sale', async () => {
        await sale({ on_sale: '1', sale_price: '12 gp' });
        const cart = await cartWith(store, 1, '', 'open', 1200);
        let res = await hxPost(dm, `/dm/stock/${line}`, { notes: '', price: '13 gp', quantity: '' });
        expect(toastsOf(res)).toEqual([{ message: 'Saved Longsword: 13 gp, unlimited.', kind: 'ok' }]);
        res = await hxPost(dm, `/dm/stock/${line}`, { notes: '', price: '11 gp', quantity: '' });
        expect(toastsOf(res)).toEqual([{ message: 'Saved Longsword: 11 gp, unlimited. Its sale price wasn’t lower than that, so it was cleared.', kind: 'ok' }]);
        expect(await saleRows()).toEqual([{ stock_id: line, sale_price_cp: null }]);
        expect(await t.conn.val('SELECT unit_price_cp FROM cart_items WHERE cart_id = ?', [cart])).toBe(1100);

        await sale({ on_sale: '1', sale_price: '10 gp' });
        res = await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', price: '10 gp' });
        expect(toastsOf(res)[0]!.message).toBe('Updated Longsword on the shelf. Its sale price wasn’t lower than that, so it was cleared.');
        expect(await saleRows()).toEqual([{ stock_id: line, sale_price_cp: null }]);
      });

      it('changes the price in open carts, at what each player pays, but not in sent or haggled ones', async () => {
        await t.conn.run('INSERT INTO store_prices (store_id, character_id, price_pct) VALUES (?, ?, 120)', [store, bryn]);
        const open = await cartWith(store, 1, '', 'open', 1800);
        const haggled = await cartWith(store, 1, '', 'open', 1700);
        await t.conn.run('UPDATE cart_items SET list_price_cp = 1800 WHERE cart_id = ?', [haggled]);
        const listed = () => t.conn.val('SELECT list_price_cp FROM cart_items WHERE cart_id = ?', [haggled]);
        const sent = await cartWith(store, 1, '', 'submitted', 1800);
        const prices = async () => (await t.conn.all('SELECT unit_price_cp FROM cart_items WHERE cart_id IN (?, ?, ?) ORDER BY cart_id', [open, haggled, sent])).map((r) => r.unit_price_cp);
        await sale({ on_sale: '1', sale_price: '10 gp' });
        expect(await prices()).toEqual([1200, 1700, 1800]);
        // The haggled line keeps its deal, but goes back to today's price, not the one before the sale.
        expect(await listed()).toBe(1200);
        await sale({});
        expect(await prices()).toEqual([1800, 1700, 1800]);
        expect(await listed()).toBe(1800);
      });

      it('leaves no haggled price where the sale comes to the same', async () => {
        const cart = await cartWith(store, 1, '', 'open', 1000);
        await t.conn.run('UPDATE cart_items SET list_price_cp = 1500');
        await sale({ on_sale: '1', sale_price: '10 gp' });
        expect(await t.conn.one('SELECT unit_price_cp, list_price_cp FROM cart_items WHERE cart_id = ?', [cart])).toEqual({ unit_price_cp: 1000, list_price_cp: null });
      });

      it('ends when the line is pulled from the shelf, and can’t be set from another campaign', async () => {
        await sale({ on_sale: '1' });
        await dm.post('/dm/campaigns', { name: 'Second' });
        expect(toastsOf(await sale({}))).toEqual([{ message: 'That item is no longer stocked.', kind: 'error' }]);
        await dm.post('/dm/campaigns/switch', { campaign_id: '1' });
        await hxPost(dm, `/dm/stock/${line}/delete`);
        expect(await saleRows()).toEqual([]);
      });
    });

    it('is pulled from the shelf and from open carts', async () => {
      await cartWith(store, 1);
      const res = await hxPost(dm, `/dm/stock/${line}/delete`);
      expect(toastsOf(res)).toEqual([{ message: 'Pulled Longsword from the shelf.', kind: 'ok' }]);
      expect(res.text).toBe('');
      expect(Number(await t.conn.val('SELECT COUNT(*) FROM cart_items'))).toBe(0);
    });

    it('stays on the shelf when it can’t be taken out of the open carts', async () => {
      await cartWith(store, 1);
      await t.conn.run(
        t.conn.driver === 'mysql'
          ? "CREATE TRIGGER refuse_removal BEFORE DELETE ON cart_items FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'refused'"
          : "CREATE TRIGGER refuse_removal BEFORE DELETE ON cart_items BEGIN SELECT RAISE(ABORT, 'refused'); END",
      );
      expect((await hxPost(dm, `/dm/stock/${line}/delete`)).status).toBe(500);
      expect(Number(await t.conn.val('SELECT COUNT(*) FROM store_stock WHERE id = ?', [line]))).toBe(1);
    });

    it('can’t be reached from another campaign', async () => {
      await dm.post('/dm/campaigns', { name: 'Second' });
      expect(toastsOf(await hxPost(dm, `/dm/stock/${line}/delete`))).toEqual([{ message: 'That item is no longer stocked.', kind: 'error' }]);
    });
  });
});

describe('stock counts', () => {
  it('refuses one too big for the shelf, without adding a new item to the catalog', async () => {
    const store = await makeStore();
    await dm.get(`/dm/stores/${store}`);
    const tooMany = { message: 'Stock at most 2,147,483,647 of a thing, or leave the count blank for unlimited.', kind: 'error' };
    expect(toastsOf(await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Mithral shirt', quantity: '2147483648' }))).toEqual([tooMany]);
    expect(await t.conn.val("SELECT COUNT(*) FROM items WHERE name = 'Mithral shirt'")).toBe(0);

    await hxPost(dm, `/dm/stores/${store}/stock`, { item: 'Longsword', quantity: '2147483647' });
    const line = Number(await t.conn.val('SELECT id FROM store_stock'));
    expect(await t.conn.val('SELECT quantity FROM store_stock')).toBe(2147483647);
    expect(toastsOf(await hxPost(dm, `/dm/stock/${line}`, { notes: '', price: '15 gp', quantity: '9999999999' }))).toEqual([tooMany]);
  });
});

describe('filling shelves at random', () => {
  let store: number;

  /** What the store stocks, A–Z: name, price and count. */
  const shelf = () =>
    t.conn.all<{ name: string; price_cp: number; quantity: number | null }>(
      'SELECT i.name, st.price_cp, st.quantity FROM store_stock st JOIN items i ON i.id = st.item_id WHERE st.store_id = ? ORDER BY i.name',
      [store],
    );

  beforeEach(async () => {
    // Longsword (weapon, 15 gp) is already in the catalog.
    for (const [name, cat, price] of [
      ['Dagger', 1, 200],
      ['Greataxe', 1, 3000],
      ['Shortbow', 1, 2500],
      ['Chain mail', 2, 7500],
      ['Room at the inn', 9, 50],
      ['Old Longsword', 1, 1500],
    ] as const) {
      await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', ?, ?, 1, ?)", [name, cat, price]);
    }
    // Another system's weapon never turns up.
    await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('3.5e', 'Falchion', 1, 1, 1000)");
    const bow = Number(await t.conn.val("SELECT id FROM items WHERE name = 'Shortbow'"));
    await t.conn.run("INSERT INTO item_tags (item_id, tag) VALUES (?, 'ranged')", [bow]);
    store = await makeStore();
    await dm.get(`/dm/stores/${store}`);
  });

  it('shows the form, with the catalog’s tags', async () => {
    const page = (await dm.get(`/dm/stores/${store}`)).text;
    expect(page).toContain('Fill at random');
    expect(page).toContain('<option value="ranged">ranged</option>');
  });

  it('stocks items of one type within a cost range, at catalog prices, with the count given', async () => {
    const res = await hxPost(dm, `/dm/stores/${store}/stock/random`, { category_id: '1', min_price: '10 gp', max_price: '25 gp', count: '5', quantity: '2' });
    expect(toastsOf(res)).toEqual([
      { message: 'Stocked Longsword, Old Longsword and Shortbow. Only 3 items match that aren’t on the shelf already.', kind: 'warn' },
    ]);
    expect(res.text).toMatch(/^<tbody id="stock-body">/);
    expect(await shelf()).toEqual([
      { name: 'Longsword', price_cp: 1500, quantity: 2 },
      { name: 'Old Longsword', price_cp: 1500, quantity: 2 },
      { name: 'Shortbow', price_cp: 2500, quantity: 2 },
    ]);
  });

  it('picks only as many as asked, skips what’s stocked, and says when nothing is left', async () => {
    let res = await hxPost(dm, `/dm/stores/${store}/stock/random`, { category_id: '1', count: '2' });
    expect(toastsOf(res)[0]!.kind).toBe('ok');
    expect(await shelf()).toHaveLength(2);
    res = await hxPost(dm, `/dm/stores/${store}/stock/random`, { category_id: '1', count: '50' });
    expect(await shelf()).toHaveLength(5);
    res = await hxPost(dm, `/dm/stores/${store}/stock/random`, { category_id: '1', count: '1' });
    expect(toastsOf(res)).toEqual([{ message: 'Nothing in the catalog matches that, apart from what’s already on the shelf.', kind: 'error' }]);
    expect(res.headers['hx-reswap']).toBe('none');
  });

  it('leaves services out of “any”, and filters by tag', async () => {
    await hxPost(dm, `/dm/stores/${store}/stock/random`, { category_id: '', count: '50' });
    expect((await shelf()).map((r) => r.name)).toEqual(['Chain mail', 'Dagger', 'Greataxe', 'Longsword', 'Old Longsword', 'Shortbow']);

    await t.conn.run('DELETE FROM store_stock');
    const res = await hxPost(dm, `/dm/stores/${store}/stock/random`, { tag: 'ranged', count: '5' });
    expect(toastsOf(res)[0]!.message).toBe('Stocked Shortbow. Only one item matches that isn’t on the shelf already.');
  });

  it('refuses a bad count or cost', async () => {
    const fail = async (form: Record<string, string>) => toastsOf(await hxPost(dm, `/dm/stores/${store}/stock/random`, form))[0]!.message;
    expect(await fail({ count: '0' })).toBe('Pick how many items to stock, from 1 to 50.');
    expect(await fail({ count: '51' })).toBe('Pick how many items to stock, from 1 to 50.');
    expect(await fail({ count: '3', min_price: 'lots' })).toBe('Write costs like “15 gp”, “5 sp” or “1 gp 5 sp”, or leave them blank.');
    expect(await fail({ count: '3', min_price: '30 gp', max_price: '2 gp' })).toBe('The lowest cost is more than the highest.');
    expect(await fail({ count: '3', category_id: '999' })).toBe('That type of item no longer exists. Reload the page and pick another.');
    expect(await fail({ count: '3', quantity: '9999999999' })).toBe('Stock at most 2,147,483,647 of a thing, or leave the count blank for unlimited.');
    expect(await shelf()).toEqual([]);
  });

  it('names the first eight in its toast, and counts the rest', async () => {
    for (let n = 1; n <= 6; n++) {
      await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', ?, 1, 1, 100)", [`Club ${n}`]);
    }
    const res = await hxPost(dm, `/dm/stores/${store}/stock/random`, { category_id: '1', count: '11' });
    expect(toastsOf(res)).toEqual([
      { message: 'Stocked Club 1, Club 2, Club 3, Club 4, Club 5, Club 6, Dagger, Greataxe and 3 more.', kind: 'ok' },
    ]);
    expect(await shelf()).toHaveLength(11);
  });
});
