import express, { type IRoute, type NextFunction, type Request, type Response, type Router } from 'express';
import type { Guard } from '../auth/guards.js';
import { UserError } from '../lib/errors.js';
import { Halt, type Ctx } from './context.js';

/** A route's handler: the request's Ctx, and its :id as a number (NaN on a path without one). */
export type Handler = (ctx: Ctx, id: number) => Promise<void>;

/** The request's Ctx, made by app.ts before the router runs. */
export function ctxOf(res: Response): Ctx {
  return res.locals.ctx as Ctx;
}

/**
 * Express middleware that runs `handler` with the request's Ctx and its :id as a number. A POST's CSRF token is
 * checked first, then the route's `guard` (see auth/guards.ts). Ctx's redirect(), page(), abort() and the like send the
 * response and throw Halt, which ends the request here. A UserError the handler doesn't catch itself is a refusal for
 * the person who asked: an error toast for htmx (leaving the page as it was), else an error page with its message. Any
 * other error goes on to the app's error handler.
 *
 * The request's database connection is handed back here, when the handler has finished with it, and not when the response
 * ends: a visitor who hangs up ends the response while the handler is still partway through, perhaps in a transaction.
 */
export function run(handler: Handler, { csrf = true, guard }: { csrf?: boolean; guard?: Guard } = {}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const ctx = ctxOf(res);
    try {
      try {
        if (csrf && req.method === 'POST') {
          await ctx.verifyCsrf();
        }
        await guard?.(ctx);
        await handler(ctx, Number(req.params.id));
      } catch (e) {
        if (e instanceof UserError && !res.headersSent) await ctx.abort(400, e.message);
        throw e;
      }
    } catch (e) {
      if (!(e instanceof Halt)) next(e);
    } finally {
      ctx.db.release();
    }
  };
}

/** A path the router has, asked for under a method it doesn't answer, such as a GET of a form's POST address. */
const notAllowed = run(async (ctx) => ctx.abort(405, 'That action is not allowed here.'), { csrf: false });

/** The routes of one feature area, declared in the order they're matched, each with the guard saying who may use it. */
export interface Routes {
  get(path: string, guard: Guard, handler: Handler): void;
  post(path: string, guard: Guard, handler: Handler): void;
}

/**
 * A Router for one feature area. `define` declares its routes; each path becomes one Express route, matched in the order
 * the path is first declared, that answers its own methods (GET answers HEAD too, as Express does) and 405 for any
 * other. A request for none of its paths passes on to the next router.
 */
export function featureRouter(define: (routes: Routes) => void): Router {
  const router = express.Router();

  // Ids are whole numbers: /dm/stores/new or /dm/stores/1e3 is no store, so it's left to fall through to a 404.
  // A param callback belongs to its own router, so each feature router has one.
  router.param('id', (_req, _res, next, value: string) => {
    next(/^\d+$/.test(value) ? undefined : 'route');
  });

  const routes = new Map<string, IRoute>();
  const route = (path: string): IRoute => {
    let r = routes.get(path);
    if (!r) {
      r = router.route(path);
      routes.set(path, r);
    }
    return r;
  };
  define({
    get: (path, guard, handler) => void route(path).get(run(handler, { guard })),
    post: (path, guard, handler) => void route(path).post(run(handler, { guard })),
  });
  for (const r of routes.values()) r.all(notAllowed);

  return router;
}
