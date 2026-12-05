import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, hxPost, makeApp, setUpDm, toasts, toastsOf, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;
let player: Browser;
let bryn: number;

async function addRequest(body: string, status = 'open', reply = ''): Promise<number> {
  return (
    await t.conn.run(
      "INSERT INTO requests (character_id, body, status, dm_reply, created_at, closed_at) VALUES (?, ?, ?, ?, '2026-01-01 00:00:00', ?)",
      [bryn, body, status, reply, status === 'closed' ? '2026-01-02 00:00:00' : null],
    )
  ).insertId;
}

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
  await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
  bryn = Number(await t.conn.val("SELECT id FROM characters WHERE name = 'Bryn'"));
  player = new Browser(t.app);
  await player.post('/login', { username: 'bryn', password: 'adventure' });
  await player.get('/requests');
});

describe('a player’s requests', () => {
  it('sends one to the DM', async () => {
    const res = await player.post('/requests', { body: '  A silvered longsword?\r\nFor the werewolf.  ' });
    expect(res.headers.location).toBe('/requests');
    const page = await player.follow(res);
    expect(toasts(page.text)).toContain('Sent to your DM.');
    expect(page.text).toContain('Waiting on DM');
    expect(await t.conn.one('SELECT body, status FROM requests')).toEqual({ body: 'A silvered longsword?\nFor the werewolf.', status: 'open' });
  });

  it('wants something written', async () => {
    const page = await player.follow(await player.post('/requests', { body: '   ' }));
    expect(toasts(page.text)).toContain('Write your request first.');
  });

  it('stops at 20 waiting, keeping what was typed', async () => {
    for (let i = 0; i < 20; i++) await addRequest(`Request ${i}`);
    let page = await player.get('/requests');
    expect(page.text).toContain('You have 20 requests waiting on your DM.');
    expect(page.text).not.toContain('name="body"');
    // A form drawn before the 20th went in still posts.
    page = await player.follow(await player.post('/requests', { body: 'One more' }));
    expect(toasts(page.text)).toContain('You have 20 requests waiting on your DM. Withdraw one, or wait for an answer, before sending more.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM requests'))).toBe(20);
    // Refused, then the DM answers one before the page comes back: the form shows what was typed.
    const refused = await player.post('/requests', { body: 'Kept text' });
    await t.conn.run("UPDATE requests SET status = 'closed' WHERE body = 'Request 0'");
    page = await player.follow(refused);
    expect(page.text).toContain('placeholder="Could the blacksmith in Millbrook make me a silvered longsword?">Kept text</textarea>');
  });

  it('withdraws one the DM hasn’t answered', async () => {
    const id = await addRequest('Never mind');
    let page = await player.follow(await player.post(`/requests/${id}/withdraw`));
    expect(toasts(page.text)).toContain('Request withdrawn.');
    const answered = await addRequest('Too late', 'closed', 'Done');
    page = await player.follow(await player.post(`/requests/${answered}/withdraw`));
    expect(toasts(page.text)).toContain('Your DM has already answered that request.');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM requests'))).toBe(1);
  });

  it('marks a reply new once, clearing the badge', async () => {
    await addRequest('Any rope?', 'closed', 'Try the docks.');
    let page = await player.get('/requests');
    expect(page.text).toContain('<span class="badge">New</span>');
    expect(page.text).toContain('DM: Try the docks.');
    expect(page.text).toContain('Answered');
    expect(await t.conn.val('SELECT reply_seen_at FROM requests')).not.toBeNull();
    page = await player.get('/requests');
    expect(page.text).not.toContain('<span class="badge">New</span>');
    expect(page.text).toContain('<span id="reply-badge" class="badge badge-empty"></span>');
  });

  it('is only for players', async () => {
    expect((await dm.get('/requests')).headers.location).toBe('/');
  });
});

describe('the DM’s player requests', () => {
  let id: number;

  beforeEach(async () => {
    id = await addRequest('A silvered longsword?');
    await dm.get('/dm/requests');
  });

  it('lists what’s waiting', async () => {
    const page = await dm.get('/dm/requests');
    expect(page.text).toContain('<h3 class="card-title" style="font-size:34px">Bryn</h3>');
    expect(page.text).toContain('A silvered longsword?');
    expect(page.text).toContain('<span id="request-badge" class="badge">1');
    await t.conn.run('DELETE FROM requests');
    expect((await dm.get('/dm/requests')).text).toContain('No requests are waiting.');
  });

  it('replies, closing the request', async () => {
    const res = await hxPost(dm, `/dm/requests/${id}/reply`, { dm_reply: 'By next session.' });
    expect(toastsOf(res)).toEqual([{ message: 'Replied to Bryn.', kind: 'ok' }]);
    expect(res.text).toContain('You: By next session.');
    expect(res.text).toContain('<span class="status status-closed">Answered</span>');
    expect(res.text).toContain('<span id="request-badge" class="badge badge-empty" hx-swap-oob="true"></span>');
    expect(await t.conn.one('SELECT status, dm_reply FROM requests')).toEqual({ status: 'closed', dm_reply: 'By next session.' });
    expect((await dm.get('/dm/requests')).text).toContain('Recently closed');
    expect(toastsOf(await hxPost(dm, `/dm/requests/${id}/close`))[0]!.message).toBe('That request has already been closed or withdrawn. Reload the page to see it.');
  });

  it('wants a reply written, or closes without one', async () => {
    expect(toastsOf(await hxPost(dm, `/dm/requests/${id}/reply`, { dm_reply: ' ' }))[0]!.message).toBe('Write a reply first, or use Close without reply.');
    const res = await hxPost(dm, `/dm/requests/${id}/close`);
    expect(toastsOf(res)).toEqual([{ message: 'Closed Bryn’s request.', kind: 'ok' }]);
    expect(res.text).toContain('<span class="status status-closed">Closed</span>');
  });

  it('says which campaign a request is in after switching', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' });
    expect(toastsOf(await hxPost(dm, `/dm/requests/${id}/reply`, { dm_reply: 'Hi' }))[0]!.message).toBe(
      'That request is in Sunken Crown, but you’ve since switched to Second. Switch back to answer it.',
    );
  });
});
