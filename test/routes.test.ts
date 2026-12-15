import { beforeAll, describe, expect, it } from 'vitest';
import { appRouter } from '../src/routes.js';
import { Browser, makeApp, setUpDm, type TestApp } from './helpers.js';

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  handle: { stack?: Layer[] };
}

/** Every route the feature routers declare: its path, and the methods it answers (GET, POST). */
function declaredRoutes(): { path: string; methods: string[] }[] {
  return (appRouter() as unknown as { stack: Layer[] }).stack
    .flatMap((layer) => layer.handle.stack ?? [])
    .flatMap((layer) =>
      layer.route ? [{ path: layer.route.path, methods: ['get', 'post'].filter((m) => layer.route!.methods[m]) }] : [],
    );
}

describe('appRouter', () => {
  it('has each path in only one feature router', () => {
    // A feature router answers 405 for its own paths under other methods, so a path in two of them would leave the
    // second one's methods unreachable.
    const paths = declaredRoutes().map((r) => r.path);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p, i) => paths.indexOf(p) !== i)).toEqual([]);
  });
});

/** The pages anyone may ask for, signed in or not. */
const OPEN_TO_ANYONE = ['/', '/login', '/logout', '/setup'];

type Who = 'anyone' | 'admin' | 'dm' | 'signedIn' | 'player';

/** Who a path is for, going by where it lives. */
function meantFor(path: string): Who {
  if (OPEN_TO_ANYONE.includes(path)) return 'anyone';
  if (path === '/admin' || path.startsWith('/admin/')) return 'admin';
  if (path === '/dm' || path.startsWith('/dm/')) return 'dm';
  if (path.startsWith('/account/')) return 'signedIn';
  return 'player';
}

describe("each route's guard", () => {
  let t: TestApp;
  let signedOut: Browser;
  let dm: Browser;
  let admin: Browser;
  let player: Browser;
  // Every guarded route, each method of it, with an id filled in. Guards turn the visitor away before the handler runs,
  // so asking changes nothing.
  const asked = declaredRoutes()
    .filter((r) => meantFor(r.path) !== 'anyone')
    .flatMap((r) => r.methods.map((method) => ({ method, path: r.path.replaceAll(':id', '1'), who: meantFor(r.path) })));

  beforeAll(async () => {
    t = await makeApp();
    dm = await setUpDm(t);
    await dm.get('/dm/party');
    await dm.post('/dm/party', { name: 'Bryn', username: 'bryn', password: 'adventure' });
    await dm.get('/dm/admin-account');
    await dm.post('/dm/admin-account', { username: 'admin', password: 'quartermaster' });
    player = new Browser(t.app);
    await player.post('/login', { username: 'bryn', password: 'adventure' });
    admin = new Browser(t.app);
    await admin.post('/login', { username: 'admin', password: 'quartermaster' });
    signedOut = new Browser(t.app);
    await signedOut.get('/login');
  });

  const ask = (b: Browser, method: string, path: string) => (method === 'get' ? b.get(path) : b.post(path));

  it('covers the player, DM, admin and any-login routes', () => {
    const whos = new Set(asked.map((a) => a.who));
    expect([...whos].sort()).toEqual(['admin', 'dm', 'player', 'signedIn']);
  });

  it('lets every login have the routes for any login', async () => {
    for (const b of [player, dm, admin]) {
      for (const { path } of asked.filter((a) => a.who === 'signedIn' && a.method === 'get')) {
        expect([path, (await b.get(path)).status]).toEqual([path, 200]);
      }
    }
  });

  it('sends a signed-out visitor to sign in from every route but the open ones', async () => {
    for (const { method, path } of asked) {
      const res = await ask(signedOut, method, path);
      expect([method, path, res.status, res.headers.location]).toEqual([method, path, 303, '/login']);
    }
  });

  it("refuses a player the DM's and the admin's routes", async () => {
    for (const { method, path } of asked.filter((a) => a.who === 'dm' || a.who === 'admin')) {
      const res = await ask(player, method, path);
      expect([method, path, res.status]).toEqual([method, path, 403]);
    }
  });

  it("refuses a DM the admin's routes, and sends them home from a player's", async () => {
    for (const { method, path, who } of asked.filter((a) => a.who === 'admin' || a.who === 'player')) {
      const res = await ask(dm, method, path);
      if (who === 'admin') expect([method, path, res.status]).toEqual([method, path, 403]);
      else expect([method, path, res.status, res.headers.location]).toEqual([method, path, 303, '/']);
    }
  });

  it("refuses the admin the DM's routes, and sends them home from a player's", async () => {
    for (const { method, path, who } of asked.filter((a) => a.who === 'dm' || a.who === 'player')) {
      const res = await ask(admin, method, path);
      if (who === 'dm') expect([method, path, res.status]).toEqual([method, path, 403]);
      else expect([method, path, res.status, res.headers.location]).toEqual([method, path, 303, '/']);
    }
  });
});
