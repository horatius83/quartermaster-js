import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let bryn: number;
let sela: number;

/** The history rows as "change label". */
function entries(page: string): string[] {
  return [...page.matchAll(/<span class="delta delta-(?:up|down)">([^<]+)<\/span>\s*(?:<span class="item-name">([^<]+)<\/span>)?[\s\S]*?<td>(?:<span class="status status-open">Party<\/span> )?([^<]+)/g)].map(
    (m) => [m[1], m[2], m[3]].filter(Boolean).join(' '),
  );
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
  await dm.post('/dm/party', { name: 'Sela' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  sela = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Sela'"));
  await dm.get(`/dm/inventory/${bryn}`);
  await hxPost(dm, `/dm/inventory/${bryn}/give`, { item: 'Rope', quantity: '2', notes: 'Silk' });
  await hxPost(dm, `/dm/inventory/${sela}/sheet`, { coin_was: '0', gp: '3', sp: '0', cp: '0', class_label: '', carry_capacity: '150' });
});

describe('the DM’s pack history', () => {
  it('lists the whole party newest first, with who each entry was for and who made it', async () => {
    const page = await dm.get('/dm/history');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h1 class="page-title">Pack History</h1>');
    expect(page.text).toContain('<th>Character</th>');
    expect(entries(page.text)).toEqual(['+3 gp Purse changed', '+2 Rope Given by the DM']);
    expect(page.text).toContain(`<a href="/dm/history/${sela}">Sela</a>`);
    expect(page.text).toContain('<div class="muted small">Silk</div>');
    expect(page.text).toContain('<td class="muted">dm</td>');
    expect(page.text).toContain('<a class="pill" href="/dm/history" aria-current="page">Whole party</a>');
    expect(page.text).not.toContain('Party purse</a>');
  });

  it('keeps the entries of a character who has left the party', async () => {
    await hxPost(dm, `/dm/party/${sela}/delete`);
    const page = await dm.get('/dm/history');
    expect(page.text).toContain('Sela <span class="muted small">(left the party)</span>');
  });

  it('shows one character’s history', async () => {
    const page = await dm.get(`/dm/history/${bryn}`);
    expect(page.text).toContain('<title>Bryn’s history');
    expect(page.text).toContain('<h1 class="page-title">Bryn’s History</h1>');
    expect(page.text).not.toContain('<th>Character</th>');
    expect(entries(page.text)).toEqual(['+2 Rope Given by the DM']);
    expect(page.text).toContain(`<a class="btn" href="/dm/inventory/${bryn}">Open pack</a>`);
    expect((await dm.get('/dm/history/999')).status).toBe(404);
  });

  it('shows the party purse’s history, and offers it while the purse is shared', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    await dm.get('/dm/party-stash');
    await hxPost(dm, '/dm/party-stash/purse', { coin_was: '0', gp: '0', sp: '5', cp: '0' });
    expect((await dm.get('/dm/history')).text).toContain('<a class="pill" href="/dm/history/party">Party purse</a>');
    const page = await dm.get('/dm/history/party');
    expect(page.text).toContain('<h1 class="page-title">Party Purse History</h1>');
    expect(entries(page.text)).toEqual(['+5 sp Purse changed']);
    expect(page.text).toContain('<a class="btn" href="/dm/party-stash">Open stash</a>');
    // In the whole party's history it links to the party purse's.
    expect((await dm.get('/dm/history')).text).toContain('<td><a href="/dm/history/party">Party purse</a></td>');
  });

  it('pages 50 at a time, with “Show older” fetching just the next rows', async () => {
    for (let i = 0; i < 55; i++) {
      await t.conn.run(
        "INSERT INTO inventory_log (campaign_id, character_id, character_name, actor_name, action, item_name, quantity, coin_cp, created_at) VALUES (1, ?, 'Bryn', '', 'remove', 'Pebble', -1, 0, '2026-01-01 00:00:00')",
        [bryn],
      );
    }
    const page = await dm.get(`/dm/history/${bryn}`);
    expect(page.text.match(/<span class="delta /g)).toHaveLength(50);
    const more = new RegExp(`hx-get="(/dm/history/${bryn}\\?before=\\d+)"`).exec(page.text);
    expect(more).not.toBeNull();
    const next = await dm.get(more![1]!, { 'HX-Request': 'true', 'HX-Target': 'tr#log-more' });
    expect(next.text).not.toContain('<html');
    expect(next.text.match(/<span class="delta /g)).toHaveLength(6);
    expect(next.text).not.toContain('log-more');
    expect(next.text).toContain('Given by the DM');
  });

  it('only shows this campaign', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' });
    expect((await dm.get('/dm/history')).text).toContain('Nothing has changed yet.');
  });
});

describe('a player’s history', () => {
  let player: Browser;

  beforeEach(async () => {
    player = new Browser(t.app);
    await player.post('/login', { username: 'bryn', password: 'adventure' });
  });

  it('shows their own pack and purse only', async () => {
    const page = await player.get('/history');
    expect(page.status).toBe(200);
    expect(page.text).toContain('<h1 class="page-title">Bryn’s History</h1>');
    expect(entries(page.text)).toEqual(['+2 Rope Given by the DM']);
    expect(page.text).not.toContain('Sela');
    expect(page.text).not.toContain(', and the party purse and stash');
  });

  it('includes the party purse’s entries, marked, while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    await dm.get('/dm/party-stash');
    await hxPost(dm, '/dm/party-stash/purse', { coin_was: '0', gp: '1', sp: '0', cp: '0' });
    const page = await player.get('/history');
    expect(page.text).toContain(', and the party purse and stash');
    expect(page.text).toContain('<span class="status status-open">Party</span> Purse changed');
    expect(entries(page.text)).toEqual(['+1 gp Purse changed', '+2 Rope Given by the DM']);
  });

  it('is only for players', async () => {
    expect((await dm.get('/history')).headers.location).toBe('/');
  });
});
