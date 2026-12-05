import { beforeEach, describe, expect, it } from 'vitest';
import { Browser, makeApp, setUpDm, toasts, type TestApp } from './helpers.js';

let t: TestApp;
let dm: Browser;

beforeEach(async () => {
  t = await makeApp();
  dm = await setUpDm(t);
  await dm.get('/dm/party');
});

/** An htmx post from the DM's page, as the party rows send them. */
function hx(path: string, form: Record<string, string> = {}) {
  return dm.agent.post(path).type('form').set({ 'HX-Request': 'true', 'X-CSRF-Token': dm.csrf }).send(form);
}

function toastOf(res: { headers: Record<string, string | undefined> }): { message: string; kind: string }[] {
  return JSON.parse(res.headers['hx-trigger'] ?? '{"qm-toast":{"items":[]}}')['qm-toast'].items;
}

describe('adding to the party', () => {
  it('adds a character with a player login, and the player can sign in', async () => {
    const res = await dm.post('/dm/party', { name: 'Bryn', class_label: 'Fighter 5', carry_capacity: '200', username: 'bryn', password: 'adventure' });
    expect(res.headers.location).toBe('/dm/party');
    const page = await dm.follow(res);
    expect(toasts(page.text)).toContain('Bryn has joined the party.');
    expect(page.text).toContain('<div class="item-name">Bryn</div>');
    expect(page.text).toContain('Fighter 5');

    expect(await t.conn.one('SELECT ch.name, ch.carry_capacity, ch.campaign_id, u.username, u.role FROM characters ch JOIN users u ON u.id = ch.user_id')).toEqual({
      name: 'Bryn',
      carry_capacity: 200,
      campaign_id: 1,
      username: 'bryn',
      role: 'player',
    });
    expect(await t.conn.val("SELECT detail FROM user_log WHERE username = 'bryn'")).toBe('Player for Bryn in Sunken Crown');

    const player = new Browser(t.app);
    const login = await player.post('/login', { username: 'bryn', password: 'adventure' });
    expect((await player.follow(login)).headers.location).toBe('/shop');
  });

  it('adds an NPC without a login', async () => {
    await dm.post('/dm/party', { name: 'Hireling', username: '', password: '' });
    expect(await t.conn.one('SELECT user_id, carry_capacity FROM characters')).toEqual({ user_id: null, carry_capacity: 150 });
    expect((await dm.get('/dm/party')).text).toContain('<span class="muted">none</span>');
  });

  it('keeps what was typed, but not the password, when it refuses', async () => {
    let res = await dm.post('/dm/party', { name: 'Bryn', class_label: 'Rogue 2', username: 'bryn', password: 'short' });
    let page = await dm.follow(res);
    expect(toasts(page.text)).toContain('Player passwords need at least 6 characters.');
    expect(page.text).toContain('value="Rogue 2"');
    expect(page.text).toContain('value="bryn"');

    res = await dm.post('/dm/party', { name: '', username: 'x' });
    expect(toasts((await dm.follow(res)).text)).toContain('Give the character a name.');
  });

  it('refuses a taken username, and leaves it out of the kept input', async () => {
    const res = await dm.post('/dm/party', { name: 'Imposter', username: 'DM', password: 'adventure' });
    const page = await dm.follow(res);
    expect(toasts(page.text)).toContain('The username “DM” is already taken.');
    expect(page.text).toContain('value="Imposter"');
    expect(page.text).not.toContain('value="DM"');
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM characters'))).toBe(0);
  });

  it('adds to the campaign being run, and shows only its party', async () => {
    await dm.post('/dm/party', { name: 'Bryn' });
    await dm.post('/dm/campaigns', { name: 'Second' });
    await dm.post('/dm/party', { name: 'Sela' });
    const page = await dm.get('/dm/party');
    expect(page.text).toContain('Sela');
    expect(page.text).not.toContain('>Bryn<');
  });
});

describe('a party row', () => {
  let charId: number;

  beforeEach(async () => {
    await dm.post('/dm/party', { name: 'Bryn', username: '', password: '' });
    charId = Number(await t.conn.val('SELECT id FROM characters'));
  });

  it('gives a character with no login one, and answers with the row', async () => {
    const res = await hx(`/dm/party/${charId}/password`, { username: 'bryn', password: 'adventure' });
    expect(res.text).toMatch(/^<tr id="party-\d+">/);
    expect(res.text).toContain('>bryn<');
    expect(res.text).toContain('>Reset<');
    expect(toastOf(res)).toEqual([{ message: 'Login created for Bryn.', kind: 'ok' }]);
    expect(await t.conn.val('SELECT u.username FROM characters ch JOIN users u ON u.id = ch.user_id')).toBe('bryn');
  });

  it('resets a player’s password, signing them out', async () => {
    await hx(`/dm/party/${charId}/password`, { username: 'bryn', password: 'adventure' });
    const player = new Browser(t.app);
    await player.post('/login', { username: 'bryn', password: 'adventure' });

    const res = await hx(`/dm/party/${charId}/password`, { password: 'new-one' });
    expect(toastOf(res)).toEqual([{ message: 'Password updated for Bryn.', kind: 'ok' }]);
    expect(await t.conn.val("SELECT detail FROM user_log WHERE action = 'password'")).toBe('Reset by their DM, for Bryn');
    // The player's session is over: home sends them to sign in, not to the shops.
    expect((await player.get('/')).headers.location).toBe('/login');
  });

  it('refuses short passwords, a missing username and a taken one with an error toast', async () => {
    for (const [form, message] of [
      [{ username: 'bryn', password: 'abc' }, 'Passwords need at least 6 characters.'],
      [{ username: '', password: 'adventure' }, 'Enter a username for this player.'],
      [{ username: 'dm', password: 'adventure' }, 'The username “dm” is already taken.'],
    ] as const) {
      const res = await hx(`/dm/party/${charId}/password`, form);
      expect(res.headers['hx-reswap']).toBe('none');
      expect(toastOf(res)).toEqual([{ message, kind: 'error' }]);
    }
  });

  it('removes a character and their login, leaving a note in the account log', async () => {
    await hx(`/dm/party/${charId}/password`, { username: 'bryn', password: 'adventure' });
    const res = await hx(`/dm/party/${charId}/delete`);
    expect(res.text).toBe('');
    expect(toastOf(res)).toEqual([{ message: 'Bryn has left the party.', kind: 'ok' }]);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM characters'))).toBe(0);
    expect(Number(await t.conn.val("SELECT COUNT(*) FROM users WHERE role = 'player'"))).toBe(0);
    expect(await t.conn.val("SELECT detail FROM user_log WHERE action = 'delete'")).toBe('Bryn left Sunken Crown');
  });

  it('can’t reach another campaign’s characters', async () => {
    await dm.post('/dm/campaigns', { name: 'Second' }); // now running Second
    const res = await hx(`/dm/party/${charId}/delete`);
    expect(toastOf(res)).toEqual([{ message: 'No such character.', kind: 'error' }]);
    expect(Number(await t.conn.val('SELECT COUNT(*) FROM characters'))).toBe(1);
  });

  it('shows the party purse in place of coin while the campaign shares one', async () => {
    await t.conn.run('UPDATE campaigns SET shared_purse = 1');
    expect((await dm.get('/dm/party')).text).toContain('<span class="muted">party purse</span>');
  });
});
