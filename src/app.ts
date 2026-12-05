import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import session from 'express-session';
import { ROOT_DIR, type Config } from './config.js';
import type { Database } from './db/index.js';
import { Ctx, Halt } from './http/context.js';
import { parseForm } from './http/form.js';
import { DbSessionStore, SESSION_LIFETIME_MS } from './http/session-store.js';
import { escapeHtml } from './lib/html.js';
import { ROUTES, compileRoutes, dispatch, type Route } from './routes.js';
import { renderLayout } from './views/layout.js';

export interface AppOptions {
  config: Config;
  db: Database;
  /** Replace the routes (the tests add their own). */
  routes?: readonly Route[];
}

/** The Express app: static assets, sessions, then every request handed to the router with its own Ctx. */
export function createApp({ config, db, routes = ROUTES }: AppOptions): express.Express {
  const app = express();
  const compiled = compileRoutes(routes);
  const base = config.basePath;

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  // tag[]=simple&tag[]=ranged as a list, the way PHP reads it.
  // Fields read as PHP read them (see http/form.ts), for the query string and for posted forms.
  app.set('query parser', (query: string) => parseForm(query));

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'SAMEORIGIN',
    });
    next();
  });

  app.use(base + '/assets', express.static(path.join(ROOT_DIR, 'public', 'assets'), { index: false }));

  app.use(express.text({ type: 'application/x-www-form-urlencoded', limit: '1mb' }));
  app.use((req: Request, _res: Response, next: NextFunction) => {
    req.body = typeof req.body === 'string' ? parseForm(req.body) : {};
    next();
  });

  app.use(
    session({
      name: 'qm_session',
      secret: config.sessionSecret,
      store: new DbSessionStore(db),
      resave: false,
      saveUninitialized: false,
      cookie: {
        path: base || '/',
        httpOnly: true,
        sameSite: 'lax',
        // Secure whenever the request came over HTTPS (behind a proxy, that needs trustProxy).
        secure: 'auto',
        maxAge: SESSION_LIFETIME_MS,
      },
    }),
  );

  const router = express.Router();
  router.use(async (req: Request, res: Response, next: NextFunction) => {
    const conn = db.connect();
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        conn.release();
      }
    };
    res.on('finish', release);
    res.on('close', release);
    const ctx = new Ctx(req, res, conn, config, renderLayout);
    try {
      await dispatch(ctx, compiled);
    } catch (e) {
      if (e instanceof Halt) return;
      next(e);
    }
  });
  app.use(base || '/', router);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    if (res.headersSent) return;
    const detail = config.debug && err instanceof Error ? `<pre>${escapeHtml(err.stack ?? err.message)}</pre>` : '';
    res
      .status(500)
      .type('html')
      .send(`<!doctype html><meta charset="utf-8"><title>Error · Quartermaster</title><h1>Something went wrong.</h1>${detail}`);
  });

  return app;
}
