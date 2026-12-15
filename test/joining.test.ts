import { beforeEach, describe, expect, it } from 'vitest';
import { formatJoinCode, makeJoinCode, normalizeJoinCode } from '../src/repo/joins.js';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let dm2: Browser;
let admin: Browser;
let bryn: Browser;

async function signIn(username: string, password: string): Promise<Browser> {
  const b = new Browser(t.app);
  const res = await b.post('/login', { username, password });
  if (res.status !== 303 || res.headers.location !== '/') throw new Error(`Sign-in failed for ${username}`);
  return b;
}

/** The join code shown on a DM's Party & logins page, as stored. */
async function codeOf(b: Browser): Promise<string> {
  const page = await b.get('/dm/party');
  const m = /class="join-code"[^>]*>([A-Z0-9-]+)</.exec(page.text);
  if (!m) throw new Error('No join code on the page');
  return normalizeJoinCode(m[1]!);
}

/** Bryn asks to join dm2's campaign, Tidewatch, as `name`. */
async function askTidewatch(name = 'Bryn the Bold', note = 'Rogue, if that suits') {
  return bryn.post('/campaigns/join', { code: formatJoinCode(await codeOf(dm2)), character_name: name, note });
}

const requestId = async () => Number(await t.conn.val('SELECT id FROM join_requests ORDER BY id DESC LIMIT 1'));

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
  await dm.get('/dm/admin-account');
  await dm.post('/dm/admin-account', { username: 'admin', password: 'quartermaster' });
  admin = await signIn('admin', 'quartermaster');
  await admin.get('/admin/users');
  await admin.post('/admin/users', { username: 'dm2', password: 'dungeon456', role: 'dm' });
  dm2 = await signIn('dm2', 'dungeon456');
  await dm2.get('/dm/campaigns');
  await dm2.post('/dm/campaigns', { name: 'Tidewatch', ruleset: '5e' });
  bryn = await signIn('bryn', 'adventure');
  await bryn.get('/campaigns');
});

describe('join codes', () => {
  it('are made from letters and digits that read clearly, and typed any which way', () => {
    const code = makeJoinCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(normalizeJoinCode(' abcd-efgh ')).toBe('ABCDEFGH');
    expect(formatJoinCode('ABCDEFGH')).toBe('ABCD-EFGH');
  });

  it('gives each campaign its own, which the DM can replace', async () => {
    const first = await codeOf(dm2);
    expect(await codeOf(dm2)).toBe(first);
    expect(await codeOf(dm)).not.toBe(first);

    const res = await dm2.post('/dm/party/join-code');
    expect(toasts((await dm2.follow(res)).text)).toContain('New join code made. The old one no longer works; requests already sent stay.');
    const second = await codeOf(dm2);
    expect(second).not.toBe(first);

    const asked = await bryn.post('/campaigns/join', { code: first, character_name: 'Bryn' });
    expect(toasts((await bryn.follow(asked)).text)).toContain('No campaign has that join code. Check it with your DM.');
  });
});

describe('asking to join', () => {
  it('lets a player ask, and the DM let them in under the name they pick', async () => {
    const res = await askTidewatch();
    expect(res.headers.location).toBe('/campaigns');
    let page = await bryn.follow(res);
    expect(toasts(page.text)).toContain('Asked to join Tidewatch as Bryn the Bold. dm2 will let you know.');
    expect(page.text).toContain('Waiting on DM');

    page = await dm2.get('/dm/party');
    expect(page.text).toContain('Asking to join');
    expect(page.text).toContain('Rogue, if that suits');
    expect(page.text).toMatch(/id="join-badge" class="badge">1/);
    // Only the campaign asked sees it.
    expect((await dm.get('/dm/party')).text).not.toContain('Asking to join');

    const accepted = await dm2.post(`/dm/party/joins/${await requestId()}/accept`, { name: 'Bryn Saltborn', class_label: 'Rogue 3', carry_capacity: '120' });
    page = await dm2.follow(accepted);
    expect(toasts(page.text)).toContain('Bryn Saltborn (bryn) has joined the party.');
    expect(page.text).toContain('<div class="item-name">Bryn Saltborn</div>');
    expect(page.text).toContain('also in 1 other campaign');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM join_requests'))).toBe(0);
    expect(
      await t.conn.all('SELECT ch.name, cp.name AS campaign, ch.class_label, ch.carry_capacity FROM characters ch JOIN campaigns cp ON cp.id = ch.campaign_id ORDER BY ch.id'),
    ).toEqual([
      { name: 'Bryn', campaign: 'Sunken Crown', class_label: '', carry_capacity: 150 },
      { name: 'Bryn Saltborn', campaign: 'Tidewatch', class_label: 'Rogue 3', carry_capacity: 120 },
    ]);
  });

  it('refuses a campaign they play in already or asked already, and a name left blank', async () => {
    let res = await bryn.post('/campaigns/join', { code: await codeOf(dm), character_name: 'Bryn again' });
    expect(toasts((await bryn.follow(res)).text)).toContain('You already play Bryn in Sunken Crown.');

    await askTidewatch();
    res = await askTidewatch('Other name');
    let page = await bryn.follow(res);
    expect(toasts(page.text)).toContain('You’ve already asked to join Tidewatch. Withdraw that request to ask again.');
    expect(page.text).toContain('value="Other name"');

    res = await bryn.post('/campaigns/join', { code: await codeOf(dm2), character_name: '' });
    expect(toasts((await bryn.follow(res)).text)).toContain('Give the character you’ll play a name.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM join_requests'))).toBe(1);
  });

  it('shows a declined request until it’s dismissed, and lets them ask again', async () => {
    await askTidewatch();
    const id = await requestId();
    let res = await dm2.post(`/dm/party/joins/${id}/decline`);
    expect(toasts((await dm2.follow(res)).text)).toContain('Request declined. They’ll see that on their Campaigns page.');
    res = await dm2.post(`/dm/party/joins/${id}/accept`, { name: 'Bryn' });
    expect(toasts((await dm2.follow(res)).text)).toContain('That request was withdrawn or already answered.');
    expect((await dm2.get('/dm/party')).text).not.toContain('Asking to join');

    let page = await bryn.get('/campaigns');
    expect(page.text).toContain('Declined');
    expect(page.text).toContain('Dismiss');

    // Asking again replaces the declined one.
    await askTidewatch('Bryn, take two');
    expect(await t.conn.all('SELECT character_name, status FROM join_requests')).toEqual([{ character_name: 'Bryn, take two', status: 'pending' }]);

    await bryn.post(`/campaigns/join/${await requestId()}/withdraw`);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM join_requests'))).toBe(0);
  });

  it('asks before making a new code', async () => {
    expect((await dm2.get('/dm/party')).text).toMatch(/<form method="post" action="\/dm\/party\/join-code"\s+hx-confirm="Make a new join code\?/);
  });

  it('tells a DM who switched campaigns since to switch back to answer', async () => {
    await askTidewatch();
    const id = await requestId();
    await dm2.post('/dm/campaigns', { name: 'Harbor', ruleset: '5e' });
    const message = 'That request is in Tidewatch, but you’ve since switched to Harbor. Switch back to answer it.';
    let res = await dm2.post(`/dm/party/joins/${id}/accept`, { name: 'Bryn' });
    expect(toasts((await dm2.follow(res)).text)).toContain(message);
    res = await dm2.post(`/dm/party/joins/${id}/decline`);
    expect(toasts((await dm2.follow(res)).text)).toContain(message);
    expect(await t.conn.val('SELECT status FROM join_requests')).toBe('pending');
  });

  it('won’t let anyone else withdraw a request, or another DM answer it', async () => {
    await askTidewatch();
    const id = await requestId();
    const res = await dm.post(`/dm/party/joins/${id}/accept`, { name: 'Sneaky' });
    expect(toasts((await dm.follow(res)).text)).toContain('That request was withdrawn or already answered.');
    await dm.post(`/dm/party/joins/${id}/decline`);
    expect(await t.conn.val('SELECT status FROM join_requests')).toBe('pending');
  });

  it('lets a DM bring a player from one of their campaigns into another the same way, not by retyping the login', async () => {
    await dm.post('/dm/campaigns', { name: 'Second Front', ruleset: '5e' });
    const res = await dm.post('/dm/party', { name: 'Bryn II', username: 'bryn', password: 'whatever1' });
    const page = await dm.follow(res);
    expect(toasts(page.text)).toContain('“bryn” already has a login. Give them this campaign’s join code, and accept their request when it comes.');
    expect(page.text).toContain('value="Bryn II"');
  });
});

describe('playing in several campaigns', () => {
  beforeEach(async () => {
    await askTidewatch();
    await dm2.post(`/dm/party/joins/${await requestId()}/accept`, { name: 'Bryn Saltborn' });
  });

  it('plays one character at a time, switched from the Campaigns page', async () => {
    let page = await bryn.get('/pack');
    expect(page.text).toContain('Bryn <span class="small">· Sunken Crown</span>');

    page = await bryn.get('/campaigns');
    expect(page.text).toContain('Playing now');
    expect(page.text).toContain('Play Bryn Saltborn');

    const tide = Number(await t.conn.val("SELECT id FROM campaigns WHERE name = 'Tidewatch'"));
    const res = await bryn.post('/campaigns/switch', { campaign_id: String(tide) });
    expect(res.headers.location).toBe('/pack');
    page = await bryn.follow(res);
    expect(toasts(page.text)).toContain('Now playing Bryn Saltborn in Tidewatch.');
    expect(page.text).toContain('Bryn Saltborn <span class="small">· Tidewatch</span>');
    // And stays there.
    expect((await bryn.get('/shop')).text).toContain('· Tidewatch');
  });

  it('won’t switch to a campaign they aren’t in', async () => {
    const res = await bryn.post('/campaigns/switch', { campaign_id: '999' });
    expect(toasts((await bryn.follow(res)).text)).toContain('You’re not in that campaign (any more).');
  });

  it('keeps the login when the character leaves one party, and lets it go with the last', async () => {
    const tideChar = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn Saltborn'"));
    await dm2.get('/dm/party');
    await hxPost(dm2, `/dm/party/${tideChar}/delete`);
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM users WHERE username = 'bryn'"))).toBe(1);

    const crownChar = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
    await hxPost(dm, `/dm/party/${crownChar}/delete`);
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM users WHERE username = 'bryn'"))).toBe(0);
  });

  it('counts what waits on the characters not being played', async () => {
    const saltborn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn Saltborn'"));
    await t.conn.run(
      "INSERT INTO requests (character_id, body, status, dm_reply, created_at, closed_at) VALUES (?, 'Boat?', 'closed', 'Yes', '2026-01-01 00:00:00', '2026-01-01 00:00:00')",
      [saltborn],
    );
    // Playing Bryn in Sunken Crown: the reply waits on Bryn Saltborn.
    let page = await bryn.get('/pack');
    expect(page.text).toMatch(/id="campaigns-badge" class="badge">1/);
    page = await bryn.get('/campaigns');
    expect(page.text).toContain('Bryn Saltborn <span class="badge">1<span class="visually-hidden"> waiting on them</span></span>');

    // Playing Bryn Saltborn, it's that character's own badge instead.
    const tide = Number(await t.conn.val("SELECT id FROM campaigns WHERE name = 'Tidewatch'"));
    page = await bryn.follow(await bryn.post('/campaigns/switch', { campaign_id: String(tide) }));
    expect(page.text).toMatch(/id="campaigns-badge" class="badge badge-empty">/);
    expect(page.text).toMatch(/id="reply-badge" class="badge">1/);
  });

  it('shows a DM no password form for a player who plays for another DM too', async () => {
    const page = await dm.get('/dm/party');
    expect(page.text).toContain('Plays for another DM too, so only they or the admin can change it.');
    expect(page.text).not.toContain('placeholder="new password"');
  });

  it('lists every character on the admin’s Users page', async () => {
    const page = await admin.get('/admin/users');
    expect(page.text).toContain('Bryn <span class="muted small">in Sunken Crown (DM dm)</span>');
    expect(page.text).toContain('Bryn Saltborn <span class="muted small">in Tidewatch (DM dm2)</span>');
  });

  it('leaves the characters in their parties when the admin deletes the login', async () => {
    const id = Number(await t.conn.val("SELECT id FROM users WHERE username = 'bryn'"));
    await admin.post(`/admin/users/${id}/delete`);
    expect(await t.conn.val("SELECT detail FROM user_log WHERE action = 'delete' AND username = 'bryn'")).toBe(
      'Bryn stays in Sunken Crown, Bryn Saltborn stays in Tidewatch without a login',
    );
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM characters WHERE user_id IS NULL'))).toBe(2);
  });
});

describe('passwords', () => {
  it('lets a player change their own', async () => {
    expect((await bryn.get('/account/password')).text).toContain('<div class="player-main">');
    let res = await bryn.post('/account/password', { current_password: 'adventure', new_password: 'short', confirm_password: 'short' });
    expect(toasts((await bryn.follow(res)).text)).toContain('Your new password needs at least 6 characters.');
    res = await bryn.post('/account/password', { current_password: 'adventure', new_password: 'sixsix', confirm_password: 'sixsix' });
    expect(res.headers.location).toBe('/');
    await signIn('bryn', 'sixsix');
  });

  it('lets only the admin reset a player who plays for two DMs', async () => {
    const crownChar = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
    // Bryn's DM can while every character is theirs...
    let res = await hxPost(dm, `/dm/party/${crownChar}/password`, { password: 'reset-one' });
    expect(toastsOf(res)).toEqual([{ message: 'Password updated for Bryn.', kind: 'ok' }]);

    // The reset signed Bryn out everywhere.
    bryn = await signIn('bryn', 'reset-one');
    await bryn.get('/campaigns');
    await askTidewatch();
    await dm2.post(`/dm/party/joins/${await requestId()}/accept`, { name: 'Bryn Saltborn' });
    // ...but not once one plays for another DM.
    res = await hxPost(dm, `/dm/party/${crownChar}/password`, { password: 'reset-two' });
    expect(toastsOf(res)).toEqual([{ message: 'bryn also plays in another DM’s campaign, so only they or the admin can change their password.', kind: 'error' }]);
    await signIn('bryn', 'reset-one');
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM characters WHERE user_id IS NOT NULL AND name LIKE 'Bryn%'"))).toBe(2);

    const id = Number(await t.conn.val("SELECT id FROM users WHERE username = 'bryn'"));
    res = await admin.post(`/admin/users/${id}/password`, { password: 'by-admin' });
    expect(toasts((await admin.follow(res)).text)).toContain('New password set for bryn. Let them know it.');
    await signIn('bryn', 'by-admin');
  });
});

describe('a player with no character', () => {
  beforeEach(async () => {
    const id = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
    await t.conn.run('UPDATE characters SET user_id = NULL WHERE id = ?', [id]);
  });

  it('starts on their campaigns, and is sent there from the rest', async () => {
    expect((await bryn.get('/')).headers.location).toBe('/campaigns');
    const res = await bryn.get('/shop');
    expect(res.headers.location).toBe('/campaigns');
    const page = await bryn.follow(res);
    expect(toasts(page.text)).toContain('You’re not in a campaign yet. Ask your DM for its join code, then ask to join here.');
    expect(page.text).not.toContain('href="/pack"');
  });

  it('can still ask to join', async () => {
    await askTidewatch();
    await dm2.post(`/dm/party/joins/${await requestId()}/accept`, { name: 'Bryn Saltborn' });
    expect((await bryn.get('/')).headers.location).toBe('/shop');
    expect((await bryn.get('/pack')).text).toContain('· Tidewatch');
  });
});
