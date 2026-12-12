import { describe, expect, it } from 'vitest';
import { appRouter } from '../src/routes.js';

interface Layer {
  route?: { path: string };
  handle: { stack?: Layer[] };
}

describe('appRouter', () => {
  it('has each path in only one feature router', () => {
    // A feature router answers 405 for its own paths under other methods, so a path in two of them would leave the
    // second one's methods unreachable.
    const paths = (appRouter() as unknown as { stack: Layer[] }).stack
      .flatMap((layer) => layer.handle.stack ?? [])
      .flatMap((layer) => (layer.route ? [layer.route.path] : []));
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p, i) => paths.indexOf(p) !== i)).toEqual([]);
  });
});
