// What MySQL and MariaDB do with the values the app saves, which SQLite wouldn't show: their collations and the sizes of
// their columns.

import { beforeEach, describe, expect, it } from 'vitest';
import { DbError } from '../../src/db/index.js';
import { parseTags } from '../../src/lib/text.js';
import { MAX_TAG_LENGTH } from '../../src/repo/items.js';
import { MAX_REQUEST_CHARS, MAX_REQUEST_REPLY_CHARS } from '../../src/repo/requests.js';
import { MAX_PRICE_PCT, PRICE_CP_LIMIT, STOCK_NOTES_MAX, biasedPrice } from '../../src/repo/stores.js';
import { Browser, hxPost, makeApp, setUpDm, type TestApp } from '../helpers.js';

const AT = '2026-01-01 00:00:00';

let t: TestApp;
let dm: Browser;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/catalog');
});

const addItem = async (name: string, ruleset = '5e') =>
  (await t.conn.run('INSERT INTO items (ruleset, name, category_id, price_cp) VALUES (?, ?, 1, 100)', [ruleset, name])).insertId;

describe('tags', () => {
  /** Save an item with these tags through the catalog's form, and read them back in the database's order. */
  async function save(text: string): Promise<string[]> {
    const res = await hxPost(dm, '/dm/catalog', { name: 'Sword', category_id: '1', weight: '1', price: '1 gp', description: '', tags: text });
    expect(res.status).toBe(200);
    return (await t.conn.all<{ tag: string }>('SELECT tag FROM item_tags ORDER BY tag')).map((r) => r.tag);
  }

  it('stay apart when only an accent or a ß differs', async () => {
    const text = 'café, cafe, straße, strasse';
    expect(await save(text)).toEqual(parseTags(text));
  });

  it('sort as the app sorts them', async () => {
    const text = '9, 10, zebra, Éclair, apple, 1e1, 010';
    expect(await save(text)).toEqual(parseTags(text));
  });

  it('filter without matching an accented twin', async () => {
    await save('cafe');
    expect((await dm.get('/dm/catalog?tag[]=cafe')).text).toContain('value="Sword"');
    expect((await dm.get('/dm/catalog?tag[]=caf%C3%A9')).text).not.toContain('value="Sword"');
  });

  it('fit at their longest', async () => {
    const longest = 'é'.repeat(MAX_TAG_LENGTH);
    expect(await save(longest)).toEqual([longest]);
  });

  it('go when their item does', async () => {
    await save('doomed');
    await t.conn.run('DELETE FROM items');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM item_tags'))).toBe(0);
  });
});

describe('item names', () => {
  it('are unique in a system whatever their case, and each system can have its own', async () => {
    await addItem('Test sword');
    await expect(addItem('TEST SWORD')).rejects.toThrow(DbError);
    await expect(addItem('Test sword', '3.5e')).resolves.toBeGreaterThan(0);
  });
});

describe('shelf notes', () => {
  it('match exactly, and fit at their longest', async () => {
    const item = await addItem('Scroll');
    const { insertId: store } = await t.conn.run('INSERT INTO stores (campaign_id, name, created_at) VALUES (1, ?, ?)', ['Shop', AT]);
    const longest = 'é'.repeat(STOCK_NOTES_MAX);
    const add = (notes: string) => t.conn.run('INSERT INTO store_stock (store_id, item_id, notes, price_cp) VALUES (?, ?, ?, 100)', [store, item, notes]);
    for (const notes of ['Shield', 'shield', longest]) await add(notes);
    await expect(add('Shield')).rejects.toThrow(DbError);
    expect((await t.conn.all('SELECT notes FROM store_stock ORDER BY id')).map((r) => r.notes)).toEqual(['Shield', 'shield', longest]);
  });

  it('keep their unique keys within what a COMPACT table can index', async () => {
    for (const table of ['store_stock', 'cart_items']) {
      await t.conn.run(`ALTER TABLE ${table} ROW_FORMAT=COMPACT`);
      const keys = await t.conn.all(`SHOW INDEX FROM ${table} WHERE Non_unique = 0 AND Key_name <> 'PRIMARY' AND Column_name = 'notes'`);
      expect(keys).toHaveLength(1);
    }
  });
});

describe('the largest values the forms allow', () => {
  it('fit a request and its reply', async () => {
    const { insertId: writer } = await t.conn.run('INSERT INTO characters (campaign_id, name, created_at) VALUES (1, ?, ?)', ['Writer', AT]);
    const body = 'é\n'.repeat(MAX_REQUEST_CHARS / 2);
    const reply = 'é'.repeat(MAX_REQUEST_REPLY_CHARS);
    await t.conn.run('INSERT INTO requests (character_id, body, dm_reply, created_at) VALUES (?, ?, ?, ?)', [writer, body, reply, AT]);
    expect(await t.conn.all('SELECT body, dm_reply FROM requests')).toEqual([{ body, dm_reply: reply }]);
  });

  it('fit the dearest price at the highest share', async () => {
    const price = biasedPrice(PRICE_CP_LIMIT, MAX_PRICE_PCT);
    const item = await addItem('Crown');
    await t.conn.run('UPDATE items SET price_cp = ? WHERE id = ?', [price, item]);
    expect(await t.conn.val('SELECT price_cp FROM items WHERE id = ?', [item])).toBe(PRICE_CP_LIMIT);
  });
});
