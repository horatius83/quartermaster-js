import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import type { Request, Response } from 'express';
import { ROOT_DIR, type Config } from '../config.js';
import type { Conn, TxConn } from '../db/index.js';
import { UserError } from '../lib/errors.js';
import { html, type Html } from '../lib/html.js';
import { isNumeric } from '../lib/money.js';
import { clip } from '../lib/text.js';
import { formList } from './form.js';
import type { Character, User } from '../repo/types.js';

/**
 * Thrown to stop a handler once its response is on its way, by redirect(), abort() and friends.
 * The router catches it.
 */
export class Halt extends Error {
  constructor() {
    super('halt');
    this.name = 'Halt';
  }
}

/** The most a stepper's taps may change a count by in one request. */
export const MAX_STEP = 1000;

/** How long input kept by backWithError() waits for its page before it's thrown away, in seconds. */
export const OLD_INPUT_TTL = 300;

export type FlashKind = 'ok' | 'warn' | 'error';
export interface Flash {
  message: string;
  kind: FlashKind;
}

/** Renders a full page (see views/layout.ts). Set by the app, so this module doesn't depend on the views. */
export type PageRenderer = (ctx: Ctx, content: Html, title: string, active: string) => Promise<Html>;

/** JSON for a header: HTTP headers are Latin-1, so anything past ASCII is written as \uXXXX. */
export function headerJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

const assetVersions = new Map<string, string>();

/**
 * Everything a handler needs for one request: the request and response, the request's database connection, and what
 * it looks up once and reuses (the signed-in user, the current campaign).
 */
export class Ctx {
  /**
   * What lookups remember for the rest of the request, such as 'user' (the signed-in login, or null) and 'campaign'. A
   * key that's missing hasn't been looked up yet; one holding null was looked up and found nothing.
   */
  readonly memo = new Map<string, unknown>();
  private toasts: Flash[] = [];
  private triggers: Record<string, unknown> = {};
  private guardedUser: User | null = null;
  private guardedCharacter: Character | null = null;

  constructor(
    readonly req: Request,
    readonly res: Response,
    readonly db: Conn,
    readonly config: Config,
    private readonly renderPage: PageRenderer,
  ) {}

  get session() {
    return this.req.session;
  }

  /** `key`'s value from earlier in this request, or `load`'s, remembered for the rest of it. */
  async remember<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (this.memo.has(key)) return this.memo.get(key) as T;
    const value = await load();
    this.memo.set(key, value);
    return value;
  }

  /**
   * Run `fn` inside a transaction; rolls back and rethrows on any error. `fn` gets this same Ctx, typed as a TxCtx, which
   * is what functions that only work inside a transaction ask for. Name it ctx too, so it stands in for the outer one.
   */
  transaction<T>(fn: (ctx: TxCtx) => Promise<T>): Promise<T> {
    return this.db.transaction(() => fn(this as unknown as TxCtx));
  }

  /** Run `fn` holding a named lock, so only one request at a time runs it (see Conn.withLock). */
  withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.db.withLock(name, fn);
  }

  // ---- Who's asking (set by the route's guard, see auth/guards.ts) -------------------------------------------------

  /** The signed-in login the route's guard let through. A route open to anyone has none, so asking is a mistake. */
  get user(): User {
    if (!this.guardedUser) throw new Error(`${this.req.method} ${this.path}: no guard on this route signs the visitor in.`);
    return this.guardedUser;
  }

  set user(user: User) {
    this.guardedUser = user;
  }

  /** The player's character, on a route guarded by playerOnly. */
  get character(): Character {
    if (!this.guardedCharacter) throw new Error(`${this.req.method} ${this.path}: only a playerOnly route has a character.`);
    return this.guardedCharacter;
  }

  set character(character: Character) {
    this.guardedCharacter = character;
  }

  // ---- URLs -------------------------------------------------------------------------------------------------------

  url(p = '/'): string {
    return this.config.basePath + p;
  }

  /**
   * URL of a file in public/assets, tagged with when it last changed. Browsers and hosts cache assets, so without the tag
   * a deploy can leave pages running new markup against an old app.js.
   */
  asset(file: string): string {
    let version = assetVersions.get(file);
    if (version === undefined) {
      try {
        version = String(Math.floor(fs.statSync(path.join(ROOT_DIR, 'public', 'assets', file)).mtimeMs / 1000));
      } catch {
        version = '';
      }
      assetVersions.set(file, version);
    }
    return this.url('/assets/' + file) + (version ? '?v=' + version : '');
  }

  /** The request's path within the app, without the base path or query string (e.g. "/dm/party"). */
  get path(): string {
    return '/' + this.req.path.replace(/^\/+|\/+$/g, '');
  }

  // ---- htmx -------------------------------------------------------------------------------------------------------

  get isHtmx(): boolean {
    return this.req.get('HX-Request') !== undefined;
  }

  get isBoosted(): boolean {
    return this.req.get('HX-Boosted') !== undefined;
  }

  /**
   * The id of the element htmx asked for, when it asked for just one (not a boosted full-page navigation). htmx sends it
   * with its tag, as "tbody#inv-body".
   */
  get htmxTarget(): string | null {
    if (!this.isHtmx || this.isBoosted) return null;
    const target = this.req.get('HX-Target');
    return target === undefined ? null : target.slice(target.indexOf('#') + 1);
  }

  // ---- Responses --------------------------------------------------------------------------------------------------

  /**
   * Send the browser to `path`. A boosted link (a GET, such as Player inventories going to the first pack) gets a plain
   * redirect, which the browser follows inside htmx's request, so the page it lands on is swapped in like any other
   * link's. Anything else htmx sent, such as a form, gets HX-Redirect, a full page load.
   */
  redirect(p: string): never {
    const to = this.url(p);
    if (this.isHtmx && !(this.isBoosted && this.req.method === 'GET')) {
      this.res.set('HX-Redirect', to).end();
    } else {
      this.res.redirect(303, to);
    }
    throw new Halt();
  }

  flash(message: string, kind: FlashKind = 'ok'): void {
    (this.session.flash ??= []).push({ message, kind });
  }

  /** Take the queued flash messages, or only those of one `kind` (leaving the rest for the layout's toasts). */
  takeFlashes(kind: FlashKind | null = null): Flash[] {
    const all = this.session.flash ?? [];
    const taken = kind === null ? all : all.filter((f) => f.kind === kind);
    const left = kind === null ? [] : all.filter((f) => f.kind !== kind);
    if (left.length) this.session.flash = left;
    else delete this.session.flash;
    return taken;
  }

  /**
   * Send a failed form submit back to `path` with an error, keeping the `keep` fields so they needn't be retyped. Only
   * fields named in `keep` are kept, so a password or token can't end up in the session by accident. A field posted as
   * a list (checkboxes, multi-selects) is kept as a list of strings, each cut to `maxLength` characters. Fields with a
   * key of their own (give[12]=2) are named 'give[key]' in `keep`, and each is kept under its full name. Line breaks are
   * kept as \n, counting one character each as the browser's maxlength does (see postText).
   */
  backWithError(p: string, message: string, keep: readonly string[], maxLength = 255): never {
    const cut = (v: string) => clip(v.replaceAll('\r\n', '\n'), maxLength);
    const fields: Record<string, string | string[]> = {};
    const body = this.body;
    for (const key of keep) {
      if (key.endsWith('[key]')) {
        const name = key.slice(0, -'[key]'.length);
        const keyed = body[name];
        for (const [k, v] of Object.entries(keyed && typeof keyed === 'object' ? keyed : {})) {
          if (typeof v === 'string') fields[`${name}[${k}]`] = cut(v);
        }
        continue;
      }
      const value = body[key];
      if (typeof value === 'string') fields[key] = cut(value);
      else if (value && typeof value === 'object') fields[key] = formList(value).map(cut);
    }
    this.session.old_input = { path: '/' + p.replace(/^\/+|\/+$/g, ''), fields, at: Math.floor(Date.now() / 1000) };
    this.flash(message, 'error');
    this.redirect(p);
  }

  /**
   * Run `fn`, sending a refusal it throws (a UserError) back to `path` as an error flash, with the `keep` fields kept
   * for the page to fill in again (see backWithError). Without this, run() shows the refusal on an error page, or as a
   * toast for htmx.
   */
  async orBack<T>(p: string, fn: () => Promise<T>, keep: readonly string[] = []): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof UserError) {
        if (keep.length) this.backWithError(p, e.message, keep);
        this.flash(e.message, 'error');
        this.redirect(p);
      }
      throw e;
    }
  }

  /**
   * Take the input kept by backWithError(), but only on the page it was sent back to: other pages (another tab, say)
   * leave it alone. Once it's older than OLD_INPUT_TTL it's thrown away, so it can't turn up later.
   */
  takeOldInput(): Record<string, string | string[]> {
    const kept = this.session.old_input;
    if (!kept) return {};
    if (Math.floor(Date.now() / 1000) - kept.at > OLD_INPUT_TTL) {
      delete this.session.old_input;
      return {};
    }
    if (kept.path !== this.path) return {};
    delete this.session.old_input;
    return kept.fields;
  }

  /** Send a full page: `content` inside the layout. */
  async page(content: Html, title = 'Quartermaster', active = ''): Promise<never> {
    const body = await this.renderPage(this, content, title, active);
    this.res.type('html').send(body.value);
    throw new Halt();
  }

  /** Send a fragment, for htmx to swap in. */
  fragment(content: Html): never {
    this.res.type('html').send(content.value);
    throw new Halt();
  }

  /** Have htmx fire `event` on the page, with `detail`, once this response is swapped in. */
  trigger(event: string, detail: unknown = true): void {
    this.triggers[event] = detail;
    this.res.set('HX-Trigger', headerJson(this.triggers));
  }

  /** Queue a toast message for an htmx response (shown by assets/app.js). */
  toast(message: string, kind: FlashKind = 'ok'): void {
    this.toasts.push({ message, kind });
    this.trigger('qm-toast', { items: this.toasts });
  }

  /** For htmx requests: show an error toast and leave the page untouched. */
  htmxFail(message: string): never {
    this.res.set('HX-Reswap', 'none');
    this.toast(message, 'error');
    this.res.end();
    throw new Halt();
  }

  async abort(code: number, message = ''): Promise<never> {
    message ||= 'Something went wrong.';
    if (this.isHtmx && !this.isBoosted) {
      // assets/app.js never swaps in a 4xx/5xx, so answer 200 with a toast instead.
      this.htmxFail(message);
    }
    if (!this.isHtmx) {
      this.res.status(code); // boosted htmx navigations need a 2xx to swap
    }
    const content = html`<main class="main"><h1 class="page-title">Hmm.</h1><p>${message}</p><p><a href="${this.url('/')}">Back to safety</a></p></main>`;
    return this.page(content, 'Error');
  }

  // ---- CSRF -------------------------------------------------------------------------------------------------------

  csrfToken(): string {
    return (this.session.csrf ??= randomBytes(32).toString('hex'));
  }

  csrfField(): Html {
    return html`<input type="hidden" name="_csrf" value="${this.csrfToken()}">`;
  }

  async verifyCsrf(): Promise<void> {
    const posted = this.body._csrf;
    const sent = typeof posted === 'string' ? posted : (this.req.get('X-CSRF-Token') ?? '');
    const expected = Buffer.from(this.csrfToken());
    const given = Buffer.from(sent);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      await this.abort(419, 'Your session expired. Reload the page and try again.');
    }
  }

  // ---- Input ------------------------------------------------------------------------------------------------------

  get body(): Record<string, unknown> {
    return (this.req.body as Record<string, unknown> | undefined) ?? {};
  }

  get query(): Record<string, unknown> {
    return this.req.query as Record<string, unknown>;
  }

  /** A posted field as one string; one posted as a list (name[]=…), which no form here sends, counts as empty. */
  postedString(key: string): string {
    const v = this.body[key];
    return typeof v === 'string' ? v : '';
  }

  postStr(key: string, max = 255): string {
    return clip(this.postedString(key).trim(), max);
  }

  /**
   * Text from a <textarea>, trimmed and cut to `max` characters. Browsers send its line breaks as \r\n but count each as
   * one character against maxlength, so they're stored as \n, or a full box would lose its end.
   */
  postText(key: string, max: number): string {
    return clip(this.postedString(key).replaceAll('\r\n', '\n').trim(), max);
  }

  postInt(key: string, fallback = 0): number {
    const v = this.body[key];
    return typeof v === 'string' && isNumeric(v) ? Math.trunc(parseFloat(v)) : fallback;
  }

  /**
   * The change a − / + stepper sends (assets/app.js gathers quick taps into one): a whole number other than 0, at most
   * MAX_STEP either way, or null for anything else.
   */
  postDelta(): number | null {
    const v = this.postedString('delta').trim();
    const n = /^-?\d{1,4}$/.test(v) ? Number(v) : 0;
    return n !== 0 && Math.abs(n) <= MAX_STEP ? n : null;
  }

  postFloat(key: string, fallback = 0): number {
    const v = this.body[key];
    return typeof v === 'string' && isNumeric(v) ? parseFloat(v) : fallback;
  }

  /** A query-string whole number: its leading digits (and sign), else 0. */
  getInt(key: string, max = 20): number {
    return parseInt(this.getStr(key, max), 10) || 0;
  }

  getStr(key: string, max = 100): string {
    const v = this.query[key];
    return clip(typeof v === 'string' ? v.trim() : '', max);
  }

  // ---- The visitor ------------------------------------------------------------------------------------------------

  /**
   * The visitor's address. Behind a proxy or CDN, the socket's address is the proxy's, shared by every visitor, so the
   * config's clientIpHeader names the header the proxy puts the real address in. For a list (X-Forwarded-For), the last
   * entry is the one the proxy added. Otherwise req.ip, which follows the trustProxy setting.
   */
  clientAddress(): string {
    const header = this.config.clientIpHeader;
    if (header) {
      const value = this.req.get(header);
      if (value !== undefined) {
        const ip = value.split(',').pop()!.trim();
        if (isIP(ip)) return ip;
      }
    }
    return (this.req.ip ?? this.req.socket.remoteAddress ?? '').slice(0, 45);
  }
}

/**
 * A Ctx inside a transaction, which only Ctx.transaction() hands out. A function that locks rows, or makes several changes
 * that must happen together, takes one instead of a Ctx, so calling it outside a transaction doesn't compile.
 */
export type TxCtx = Ctx & { readonly db: TxConn };
