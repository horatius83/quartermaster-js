import { beforeEach, describe, expect, it } from 'vitest';
import { SIGN_IN_TRIES_PER_ADDRESS, SIGN_IN_TRIES_PER_NAME } from '../src/auth/passwords.js';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;

beforeEach(async () => {
  t = await makeApp();
});

describe('setup', () => {
  it('sends a fresh install to /setup', async () => {
    const b = new Browser(t.app);
    const res = await b.get('/');
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/setup');
    const page = await b.follow(res);
    expect(page.text).toContain('First, the Dungeon Master');
  });

  it('makes the first DM and their campaign, signs them in and logs it', async () => {
    const b = await setUpDm(t);
    const user = await t.conn.one('SELECT * FROM users');
    expect(user).toMatchObject({ username: 'dm', role: 'dm', session_version: 0 });
    expect(user!.password_hash).toMatch(/^\$2y\$04\$/); // the $2y$ prefix, at the configured cost
    expect(await t.conn.one('SELECT name, ruleset, owner_user_id FROM campaigns')).toEqual({ name: 'Sunken Crown', ruleset: '5e', owner_user_id: 1 });
    expect(await t.conn.one('SELECT actor_name, action, username, detail FROM user_log')).toEqual({
      actor_name: 'dm',
      action: 'create',
      username: 'dm',
      detail: 'First DM, at setup',
    });
    // Signed in: Campaigns shows the new one as running now.
    const page = await b.get('/dm/campaigns');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Running now');
    expect(toasts(page.text)).toContain('Welcome, Dungeon Master. Add your players to get started.');
  });

  it('keeps what was typed (but never the password) when setup is refused', async () => {
    const b = new Browser(t.app);
    await b.get('/setup');
    const res = await b.post('/setup', { username: 'dm', password: 'short', campaign: 'Hoard', ruleset: 'pf2e' });
    expect(res.headers.location).toBe('/setup');
    const page = await b.follow(res);
    expect(page.text).toContain('Pick a username, a password of at least 8 characters and a campaign name.');
    expect(page.text).toContain('value="Hoard"');
    expect(page.text).toContain('<option value="pf2e" selected>');
    expect(page.text).not.toContain('short');
    // The kept input is for that page once: a reload is empty.
    expect((await b.get('/setup')).text).not.toContain('value="Hoard"');
  });

  it('closes once a DM exists', async () => {
    await setUpDm(t);
    const res = await new Browser(t.app).get('/setup');
    expect(res.headers.location).toBe('/login');
  });
});

describe('signing in', () => {
  beforeEach(async () => {
    await setUpDm(t);
  });

  it('signs in with the right password and goes home', async () => {
    const b = new Browser(t.app);
    await b.get('/login');
    const res = await b.post('/login', { username: 'DM', password: 'dungeon123' }); // names match case-insensitively
    expect(res.headers.location).toBe('/');
    expect((await b.follow(res)).headers.location).toBe('/dm');
  });

  it('refuses a wrong password without saying which half was wrong', async () => {
    const b = new Browser(t.app);
    for (const form of [
      { username: 'dm', password: 'wrong-one' },
      { username: 'nobody', password: 'dungeon123' },
    ]) {
      const res = await b.post('/login', form);
      expect(res.status).toBe(200);
      expect(res.text).toContain('That name and password don’t match our ledger.');
    }
  });

  it(`pauses a name after ${SIGN_IN_TRIES_PER_NAME} wrong tries from one address, even with the right password`, async () => {
    const b = new Browser(t.app);
    for (let i = 0; i < SIGN_IN_TRIES_PER_NAME; i++) {
      await b.post('/login', { username: 'dm', password: 'wrong' });
    }
    const res = await b.post('/login', { username: 'dm', password: 'dungeon123' });
    expect(res.text).toContain('Too many wrong passwords. Wait 15 minutes and try again.');
    const log = await t.conn.all("SELECT username, detail FROM user_log WHERE action = 'lockout'");
    expect(log).toHaveLength(1);
    expect(log[0]!.username).toBe('dm');
    expect(log[0]!.detail).toMatch(/^Too many wrong passwords at sign-in from .+; paused for 15 minutes$/);
  });

  it('counts wrong tries sent all at once as it does one by one', async () => {
    const guesser = new Browser(t.app);
    await guesser.get('/login');
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => guesser.post('/login', { username: 'dm', password: `guess ${i}` })));
    // Only as many as the limit were checked against the password, and the pause is in the log, once.
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM login_attempts'))).toBe(SIGN_IN_TRIES_PER_NAME);
    expect(answers.filter((res) => res.text.includes('That name and password don’t match our ledger.'))).toHaveLength(SIGN_IN_TRIES_PER_NAME - 1);
    expect(await t.conn.all("SELECT username FROM user_log WHERE action = 'lockout'")).toEqual([{ username: 'dm' }]);
  });

  it(`pauses an address after ${SIGN_IN_TRIES_PER_ADDRESS} wrong tries across names, logging only real ones`, async () => {
    const b = new Browser(t.app);
    for (let i = 0; i < SIGN_IN_TRIES_PER_ADDRESS; i++) {
      await b.post('/login', { username: i === 0 ? 'dm' : `stranger${i}`, password: 'wrong' });
    }
    const detail = await t.conn.val<string>("SELECT detail FROM user_log WHERE action = 'lockout' AND user_id IS NULL");
    expect(detail).toMatch(/^20 wrong passwords from .+; paused for 15 minutes, for: dm, and 19 names with no login$/);
  });

  it('counts IPv6 addresses by their /64 when a CDN header names the visitor', async () => {
    t = await makeApp({ CLIENT_IP_HEADER: 'CF-Connecting-IP' });
    await setUpDm(t);
    const b = new Browser(t.app);
    await b.post('/login', { username: 'dm', password: 'wrong' }, { 'CF-Connecting-IP': '2001:db8:1:2::10' });
    await b.post('/login', { username: 'dm', password: 'wrong' }, { 'CF-Connecting-IP': '2001:db8:1:2::99' });
    expect((await t.conn.all('SELECT DISTINCT ip FROM login_attempts')).map((r) => r.ip)).toEqual(['2001:db8:1:2::/64']);
  });

  it('rehashes a password made at another cost', async () => {
    await t.conn.run("UPDATE users SET password_hash = ? WHERE username = 'dm'", [
      // "dungeon123" at cost 5.
      (await import('bcryptjs')).default.hashSync('dungeon123', 5),
    ]);
    const b = new Browser(t.app);
    await b.post('/login', { username: 'dm', password: 'dungeon123' });
    expect(await t.conn.val("SELECT password_hash FROM users WHERE username = 'dm'")).toMatch(/^\$2y\$04\$/);
  });

  it('signs out', async () => {
    const b = new Browser(t.app);
    await b.post('/login', { username: 'dm', password: 'dungeon123' });
    const res = await b.post('/logout');
    expect(res.headers.location).toBe('/login');
    expect((await b.get('/dm/campaigns')).headers.location).toBe('/login');
  });
});

describe('requests', () => {
  it('refuses a post without the CSRF token', async () => {
    const b = await setUpDm(t);
    const res = await b.post('/dm/campaigns', { _csrf: 'nope', name: 'Sneaky' });
    expect(res.status).toBe(419);
    expect(res.text).toContain('Your session expired. Reload the page and try again.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM campaigns'))).toBe(1);
  });

  it('takes the token from the header htmx sends, and answers htmx errors with a toast', async () => {
    const b = await setUpDm(t);
    const ok = await b.agent
      .post('/dm/campaigns')
      .type('form')
      .set({ 'HX-Request': 'true', 'X-CSRF-Token': b.csrf })
      .send({ name: 'Second' });
    expect(ok.headers['hx-redirect']).toBe('/dm/party');

    const bad = await b.agent.post('/dm/campaigns').type('form').set({ 'HX-Request': 'true', 'X-CSRF-Token': 'nope' }).send({ name: 'x' });
    expect(bad.status).toBe(200);
    expect(bad.headers['hx-reswap']).toBe('none');
    expect(JSON.parse(bad.headers['hx-trigger']!)).toEqual({
      'qm-toast': { items: [{ message: 'Your session expired. Reload the page and try again.', kind: 'error' }] },
    });
  });

  it('writes toasts past ASCII as \\u escapes, since headers are Latin-1', async () => {
    const b = await setUpDm(t);
    // The campaign doesn't share a purse, so the party stash refuses, with a curly apostrophe.
    const res = await b.agent.post('/dm/party-stash/give').type('form').set({ 'HX-Request': 'true', 'X-CSRF-Token': b.csrf }).send({});
    expect(res.headers['hx-trigger']).toBe('{"qm-toast":{"items":[{"message":"This campaign doesn\\u2019t share a party purse.","kind":"error"}]}}');
    expect(JSON.parse(res.headers['hx-trigger']!)['qm-toast'].items[0].message).toBe('This campaign doesn’t share a party purse.');
  });

  it('answers unknown paths with 404 and wrong methods with 405', async () => {
    const b = await setUpDm(t);
    expect((await b.get('/nowhere')).status).toBe(404);
    expect((await b.get('/logout')).status).toBe(405);
    expect((await b.post('/dm/stock/spells')).status).toBe(405);
    // Ids are whole numbers, so these are no store at all.
    expect((await b.get('/dm/stores/new')).status).toBe(404);
    expect((await b.get('/dm/stores/1e3')).status).toBe(404);
    // A path that's nowhere is a 404 before any CSRF check.
    expect((await b.post('/nowhere', { _csrf: 'nope' })).status).toBe(404);
    // GET routes answer HEAD, and a trailing slash is the same page.
    expect((await b.agent.head('/dm/campaigns')).status).toBe(200);
    expect((await b.get('/dm/campaigns/')).status).toBe(200);
  });

  it('serves the assets with a version tag and sets the security headers', async () => {
    const b = new Browser(t.app);
    const page = await b.get('/login');
    expect(page.text).toMatch(/href="\/assets\/app\.css\?v=\d+"/);
    expect(page.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    // Pages and redirects depend on the session, so no cache (Hostinger's CDN, say) may keep them; assets may be kept.
    expect(page.headers['cache-control']).toBe('private, no-store');
    expect((await b.get('/')).headers['cache-control']).toBe('private, no-store');
    const css = await b.get('/assets/app.css');
    expect(css.status).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
    expect(css.headers['cache-control']).not.toContain('no-store');
  });

  it('lives under a base path', async () => {
    t = await makeApp({ BASE_PATH: '/qm/' });
    const b = new Browser(t.app);
    const res = await b.get('/qm/');
    expect(res.headers.location).toBe('/qm/setup');
    const page = await b.get('/qm/setup');
    expect(page.text).toContain('action="/qm/setup"');
    expect(page.text).toContain('href="/qm/assets/app.css');
    expect(page.headers['set-cookie']?.[0]).toContain('Path=/qm');
  });
});

describe('changing your password', () => {
  it('keeps you signed in here and signs out every other session', async () => {
    const here = await setUpDm(t);
    const elsewhere = new Browser(t.app);
    await elsewhere.post('/login', { username: 'dm', password: 'dungeon123' });
    expect((await elsewhere.get('/dm/campaigns')).status).toBe(200);

    await here.get('/account/password');
    const res = await here.post('/account/password', { current_password: 'dungeon123', new_password: 'new-secret', confirm_password: 'new-secret' });
    expect(res.headers.location).toBe('/');
    expect((await here.get('/dm/campaigns')).status).toBe(200);
    expect((await elsewhere.get('/dm/campaigns')).headers.location).toBe('/login');
    expect(await t.conn.val("SELECT detail FROM user_log WHERE action = 'password'")).toBe('Changed their own password');
  });

  it('refuses a wrong current password, then signs a guesser out', async () => {
    const b = await setUpDm(t);
    for (let i = 1; i < SIGN_IN_TRIES_PER_NAME; i++) {
      const res = await b.post('/account/password', { current_password: 'guess', new_password: 'new-secret', confirm_password: 'new-secret' });
      expect(res.headers.location).toBe('/account/password');
    }
    // The wrong try that reaches the limit signs the session out straight away.
    const out = await b.post('/account/password', { current_password: 'guess', new_password: 'new-secret', confirm_password: 'new-secret' });
    expect(out.headers.location).toBe('/login');
    const page = await b.follow(out);
    expect(toasts(page.text)).toContain('Too many wrong passwords. Wait 15 minutes and try again. You’ve been signed out.');
    expect((await b.get('/dm/campaigns')).headers.location).toBe('/login');
  });

  it('wants the new password twice, and long enough', async () => {
    const b = await setUpDm(t);
    let res = await b.post('/account/password', { current_password: 'dungeon123', new_password: 'short', confirm_password: 'short' });
    expect(toasts((await b.follow(res)).text)).toContain('Your new password needs at least 8 characters.');
    res = await b.post('/account/password', { current_password: 'dungeon123', new_password: 'new-secret', confirm_password: 'other-secret' });
    expect(toasts((await b.follow(res)).text)).toContain('The two new passwords don’t match.');
  });
});
