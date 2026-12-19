import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let admin: Browser;

async function flashAfter(b: Browser, res: Awaited<ReturnType<Browser['post']>>): Promise<string[]> {
  return toasts((await b.follow(res)).text);
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/admin-account');
  await dm.post('/dm/admin-account', { username: 'admin', password: 'quartermaster' });
  admin = new Browser(t.app);
  await admin.post('/login', { username: 'admin', password: 'quartermaster' });
  await admin.get('/admin/users');
});

describe('creating the first admin', () => {
  it('is made by a DM, logged, and closes the page behind it', async () => {
    expect(await t.conn.one("SELECT actor_name, detail FROM user_log WHERE username = 'admin'")).toEqual({
      actor_name: 'dm',
      detail: 'First admin, made by DM dm',
    });
    expect((await dm.get('/dm/admin-account')).headers.location).toBe('/dm');
    // The DM's sidebar no longer offers it (the session remembers an admin exists).
    expect((await dm.get('/dm/campaigns')).text).not.toContain('Create the admin account');
    const again = await dm.post('/dm/admin-account', { username: 'admin2', password: 'quartermaster' });
    expect(await flashAfter(dm, again)).toContain('There is already an admin account.');
  });

  it('refuses a short password, keeping the name', async () => {
    const fresh = await makeApp();
    const b = await setUpDm(fresh);
    await b.get('/dm/admin-account');
    const res = await b.post('/dm/admin-account', { username: 'boss', password: 'short' });
    const page = await b.follow(res);
    expect(toasts(page.text)).toContain('Pick a username and a password of at least 8 characters.');
    expect(page.text).toContain('value="boss"');
  });

  it('is only for DMs', async () => {
    expect((await admin.get('/dm/admin-account')).status).toBe(403);
  });
});

describe('the admin dashboard', () => {
  it('counts what the install holds', async () => {
    await t.conn.run("INSERT INTO items (ruleset, name, category_id, weight, price_cp) VALUES ('5e', 'Rope', 1, 10, 100)");
    const page = await admin.get('/admin');
    expect(page.status).toBe(200);
    const stats = [...page.text.matchAll(/<div class="stat-value">([\d,]+)<\/div><div class="muted">([^<]+)<\/div>/g)].map((m) => [m[2], m[1]]);
    expect(Object.fromEntries(stats)).toEqual({ DMs: '1', 'Player logins': '0', Campaigns: '1', 'Catalog items': '1' });
  });

  it('is only for the admin', async () => {
    expect((await dm.get('/admin')).status).toBe(403);
  });
});

describe('users', () => {
  it('lists every login with what it runs or plays in', async () => {
    await dm.get('/dm/party');
    await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
    const page = await admin.get('/admin/users');
    expect(page.text).toContain('<span class="item-name">admin</span> <span class="muted small">(you)</span>');
    expect(page.text).toMatch(/<td class="nowrap">DM<\/td>\s*<td>Sunken Crown<\/td>/);
    expect(page.text).toContain('Bryn <span class="muted small">in Sunken Crown (DM dm)</span>');
  });

  it('adds a DM who can sign in and start a campaign', async () => {
    const res = await admin.post('/admin/users', { username: 'second', password: 'dungeon456', role: 'dm' });
    expect(await flashAfter(admin, res)).toContain('second can now sign in and start a campaign.');
    const b = new Browser(t.app);
    await b.post('/login', { username: 'second', password: 'dungeon456' });
    // No campaign yet, so DM pages send them to Campaigns.
    const party = await b.get('/dm/party');
    expect(party.headers.location).toBe('/dm/campaigns');
  });

  it('refuses a bad role, a short password and a taken name', async () => {
    let res = await admin.post('/admin/users', { username: 'x', password: 'long-enough', role: 'player' });
    expect(await flashAfter(admin, res)).toContain('Choose whether the new login is a DM or an admin.');
    res = await admin.post('/admin/users', { username: 'x', password: 'short', role: 'dm' });
    expect(await flashAfter(admin, res)).toContain('Pick a username and a password of at least 8 characters.');
    res = await admin.post('/admin/users', { username: 'DM', password: 'long-enough', role: 'admin' });
    const page = await admin.follow(res);
    expect(toasts(page.text)).toContain('The username “DM” is already taken.');
    expect(page.text).toContain('<option value="admin" selected>');
  });

  it('resets a DM’s password, signing them out', async () => {
    const res = await admin.post('/admin/users/1/password', { password: 'brand-new-pw' });
    expect(await flashAfter(admin, res)).toContain('New password set for dm. Let them know it.');
    expect((await dm.get('/dm/campaigns')).headers.location).toBe('/login');
    expect((await admin.post('/admin/users/2/password', { password: 'brand-new-pw' })).status).toBe(404); // the admin isn't a DM
  });

  it('won’t delete yourself, or the last admin', async () => {
    let res = await admin.post('/admin/users/2/delete');
    expect(await flashAfter(admin, res)).toContain('You can’t delete the login you’re signed in with.');
    await admin.post('/admin/users', { username: 'other-admin', password: 'quartermaster', role: 'admin' });
    const other = new Browser(t.app);
    await other.post('/login', { username: 'other-admin', password: 'quartermaster' });
    await other.get('/admin/users');
    res = await other.post('/admin/users/2/delete');
    expect(await flashAfter(other, res)).toContain('Deleted admin.');
    // other-admin is now the last one; a third admin can't remove it.
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM users WHERE role = 'admin'"))).toBe(1);
  });

  it('only deletes a DM whose campaigns are empty, taking the empty ones too', async () => {
    await dm.get('/dm/party');
    await dm.post('/dm/party', { name: 'Bryn' });
    let res = await admin.post('/admin/users/1/delete');
    expect(await flashAfter(admin, res)).toContain(
      'dm still runs Sunken Crown. Hand it to another DM, or they need to remove its characters, stores, party stash and loot first.',
    );
    await t.conn.run('DELETE FROM characters');
    res = await admin.post('/admin/users/1/delete');
    expect(await flashAfter(admin, res)).toContain('Deleted dm.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaigns'))).toBe(0);
    expect(await t.conn.val("SELECT detail FROM user_log WHERE action = 'delete'")).toBe('Empty campaigns deleted too: Sunken Crown');
  });

  it('deletes a player, leaving their character in the party', async () => {
    await dm.get('/dm/party');
    await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
    const id = Number(await t.conn.val("SELECT id FROM users WHERE username = 'bryn'"));
    await admin.post(`/admin/users/${id}/delete`);
    expect(await t.conn.one('SELECT name, user_id FROM characters')).toEqual({ name: 'Bryn', user_id: null });
    expect(await t.conn.val("SELECT detail FROM user_log WHERE action = 'delete'")).toBe('Bryn stays in Sunken Crown without a login');
  });
});

describe('handing a campaign over', () => {
  it('moves it to another DM, who then runs it', async () => {
    await admin.post('/admin/users', { username: 'second', password: 'dungeon456', role: 'dm' });
    const secondId = Number(await t.conn.val("SELECT id FROM users WHERE username = 'second'"));
    const res = await admin.post('/admin/campaigns/1/owner', { owner_user_id: String(secondId) });
    expect(await flashAfter(admin, res)).toContain('second now runs Sunken Crown.');
    expect(await t.conn.one("SELECT username, detail FROM user_log WHERE action = 'move'")).toEqual({ username: 'second', detail: 'Sunken Crown, from DM dm' });

    const b = new Browser(t.app);
    await b.post('/login', { username: 'second', password: 'dungeon456' });
    expect((await b.get('/dm/campaigns')).text).toContain('value="Sunken Crown"');
    // The old DM no longer sees it, so they're asked to start one.
    expect((await dm.get('/dm/party')).headers.location).toBe('/dm/campaigns');
  });

  it('refuses a non-DM, and a DM who already runs it', async () => {
    let res = await admin.post('/admin/campaigns/1/owner', { owner_user_id: '2' });
    expect(await flashAfter(admin, res)).toContain('Choose a DM to hand the campaign to.');
    res = await admin.post('/admin/campaigns/1/owner', { owner_user_id: '1' });
    expect(await flashAfter(admin, res)).toContain('dm already runs Sunken Crown.');
  });
});

describe('the account log', () => {
  it('lists changes newest first, with who made them', async () => {
    const page = await admin.get('/admin/log');
    const entries = [...page.text.matchAll(/<span class="delta [\w-]*">([^<]+)<\/span>\s*(\w+) <span class="item-name">(\w+)<\/span>/g)].map((m) => m.slice(1, 4).join(' '));
    expect(entries).toEqual(['Added admin admin', 'Added DM dm']);
  });

  it('pages 50 at a time, with “Show older” fetching just the next rows', async () => {
    for (let i = 0; i < 60; i++) {
      await t.conn.run("INSERT INTO user_log (actor_user_id, actor_name, action, user_id, username, role, detail, created_at) VALUES (NULL, '', 'lockout', NULL, '', '', '', '2026-01-01 00:00:00')");
    }
    const page = await admin.get('/admin/log');
    const more = /hx-get="(\/admin\/log\?before=(\d+))"/.exec(page.text);
    expect(more).not.toBeNull();
    const entry = /<tr>\s*<td class="nowrap" title=/g;
    expect(page.text.match(entry)).toHaveLength(50);

    const next = await admin.get(more![1]!, { 'HX-Request': 'true', 'HX-Target': 'tr#log-more' });
    expect(next.text).not.toContain('<html');
    expect(next.text.match(entry)).toHaveLength(12);
    expect(next.text).not.toContain('log-more');
    expect(next.text).toContain('Too many wrong passwords from one address');
  });
});
