# quartermaster-js

An Express + TypeScript port of [Quartermaster](https://github.com/horatius83/quartermaster), a small web app for running a tabletop RPG's economy: the DM keeps every player's pack and purse, opens shops with their own stock, and approves what players put in their carts.

The PHP app's README describes how the app behaves (money, carts, sales, the party purse, campaigns, logins). This port keeps that behaviour, the same database schema and the same htmx front end, so it can run against the PHP app's existing database.

## Status

The port happened in slices, and every page of the PHP app is ported now:

| Area | State |
| --- | --- |
| Database layer (MySQL + SQLite), schema, automatic upgrades 001–013 | ported |
| Sessions (stored in the database), CSRF, flash messages, kept form input | ported |
| Sign in / out, wrong-password limits and the account log, first-run setup | ported |
| Change password | ported |
| Layout: DM sidebar, admin sidebar, player top bar, badges, toasts | ported |
| DM → Campaigns: start, rename, switch, delete, set an older campaign's system, share / split the party purse | ported |
| DM → Party & logins: add characters and NPCs, give a character a login, reset a player's password, remove a character | ported |
| DM → Create the admin account | ported |
| Admin: dashboard counts, Users (add, delete, reset a DM's password, hand a campaign to another DM), Account log | ported |
| Admin: loading each system's SRD gear and magic items (skipping names the catalog has, tidying old descriptions, moving items an earlier version of the data misfiled), and the catalog's notice while they aren't loaded | ported |
| DM → Dashboard: the party's cards, the party purse, carts, offers and requests waiting, stores | ported |
| DM → Player inventories: give items (adding new ones to the catalog), − / +, move to another pack or the party stash, remove, the character sheet, category filters | ported |
| The give form's catalog suggestions and item details | ported |
| DM → Pack history: the whole party's, the party purse's, one character's, paged with "Show older" | ported |
| DM → Party stash: the party purse, adding to the stash, − / +, handing a stack to a character, removing it | ported |
| Player → History: their own pack and purse, with the party purse's while it's shared | ported |
| DM → Stores: open, rename, show or hide, delete, copy to another campaign (shelves too when it plays the same system), who can shop there and what each pays | ported |
| DM → Stores' shelves: stock items (adding new ones to the catalog), spell suggestions for scrolls, price, stock and notes in place, who can see a line, pull a line, keeping open carts in step | ported |
| DM → Item catalog: add, edit in place, delete, tags, search, category and tag filters, pages of 50 | ported |
| DM → Cart review: approve (paying from the purse or the party purse, filling the pack, lowering the stock), decline with a note, change a quantity or haggle a price in place, refusing a cart that changed since the page showed it | ported |
| DM → Sale offers: accept the asking price, counter or change a counter-offer, reject or withdraw | ported |
| Player → Shops: the stores open to them, wares filtered by category and tag at the prices they pay, the cart (add, − / +, send to the DM with a note, withdraw to change it) | ported |
| Player → My pack: the pack and purse, offering stacks for sale, withdrawing an offer, accepting or declining a counter-offer, putting things in and taking them from the party stash, their orders | ported |
| DM → Player requests: reply (closing the request) or close without one | ported |
| Player → Requests: write to the DM (up to 20 waiting), withdraw one, see replies marked New once | ported |

New in this app, with no PHP counterpart:

| Area | State |
| --- | --- |
| DM → Loot: fill a haul with coin and items, then give it all to one character, or split its coin evenly and let the party claim its items. Give each item to who should have it, writing how many of a stack each character gets, roll between rival claims, or put it in the loot box. Sell from the loot box, the proceeds split evenly, to one character, or in shares the DM writes (into the party purse while it's shared) | new |
| Player → Loot: claim an item (as many of a stack as they like) or send it to the loot box, change their mind until the DM hands it out, see rival claims and the loot box | new |

## Stack

- **Express 5** on Node, written in **TypeScript** (compiled to `dist/` with `tsc`).
- **htmx 2** and the original CSS and fonts, served from `public/assets`, with `app.js` (the few helpers alongside htmx) as an ES module.
- **Express's own Router** (`src/routes.ts`): `router.get('/dm/stores/:id', …)` and the like, with a small adapter that hands each handler the request's `Ctx`.
- **Views are typed functions**: each returns an `html` tagged template (`src/lib/html.ts`) that escapes every value it interpolates, as the PHP views' `e()` did. Markup from another template passes through untouched; `raw()` is for the few strings built by hand.
- **MySQL/MariaDB** in production through `mysql2`, **SQLite** locally and in the tests through `better-sqlite3` (a dev dependency).
- **bcryptjs** for passwords. New hashes are written with PHP's `$2y$` prefix, so PHP's `password_verify()` accepts them and existing PHP hashes keep working here.

## Running locally

Node 22 or newer (the app itself runs on 20.12+, but the dev tools need 22).

```powershell
npm install
Copy-Item .env.example .env   # then set SESSION_SECRET; DB_DRIVER=sqlite needs nothing else
npm run dev
```

Open http://localhost:3000. A new database starts at `/setup`, which makes the first DM and campaign. `npm run dev` restarts on every change; `npm run build` then `npm start` runs the compiled app, as production does.

## Tests

```powershell
npm test
```

[Vitest](https://vitest.dev) runs unit tests for the money, text, HTML and database helpers, and integration tests that drive the whole app over HTTP with [supertest](https://github.com/ladjs/supertest), each on its own in-memory SQLite database (`test/helpers.ts` builds it and signs in a DM). They cover setup, signing in, the wrong-password limits and their account-log entries, CSRF, htmx error toasts, changing a password signing out other sessions, every Campaigns action and the party purse's pooling and splitting, every Party & logins action, the admin's logins, hand-overs and paged account log, the DM dashboard, every Player inventories and party stash action with its history entries, the catalog suggestions, the DM's and players' history pages, every Stores, shelf and Item catalog action, every Cart review and Sale offers action with the coin, stock, pack and history they change, every Loot and loot box action on both sides with the coin and history they move, the player's shop, cart and My pack, both sides of requests, loading the SRD items (each status the dashboard shows, skipping a DM's own item, tidying and moving old rows, the refusals) and the catalog's notice, the spell suggestions and the PHP-style form parser. `test/db.test.ts` also upgrades a database from before campaigns, using the PHP repository's fixture. `npm run typecheck` checks the types, tests included. The *Tests* workflow runs both, and a build, on every pull request.

The automated tests all use SQLite. The MySQL side (loading the schema into an empty database, sessions, the purse transactions, copying items to another system, the lockout log, a restart) was checked by hand against MySQL 8.4 in Docker. The loot upgrade (014) was checked the same way against MySQL 8.4 and MariaDB 10.11 and 11.4: on an empty database, on one with data, on one from the PHP app's first version, finishing after being cut short, with several copies of the app starting at once, and imported by hand. Upgrade 015 was checked on all three too, from an empty database, from 013, and from 014 with claims in it. The test suite, apart from `test/db.test.ts`, was also run against all three with a temporary copy of `test/helpers.ts`. There's no automated MySQL run yet.

The PHP repository's Playwright suite still describes the behaviour end to end; it isn't ported yet.

## Deploying to Hostinger

This runs as a **Node.js Web App**, which needs a Business or Cloud web hosting plan (or a VPS). The settings follow [Hostinger's Express guide](https://docs.hostinger.com/node.js/overview-1/express).

1. **Create the database** in hPanel under *Databases → MySQL Databases*, and note its name, user and password. The app loads the schema into an empty database by itself on first start, so there's nothing to import. To keep the PHP app's data instead, point it at that database: the schema is the same, any missing upgrades run on start, and everyone's passwords still work.
2. **Add the app** in hPanel under *Websites → Add website → Node.js Apps*, importing this repository from GitHub. Use:
   - framework / application type: **Express**
   - Node version: **22** (or newer)
   - build command: **`npm run build`**; output directory: **`dist`**; entry file: **`dist/server.js`** (`npm start` runs the same)
3. **Set the environment variables** in the app's settings (see `.env.example` for all of them):
   - `DB_DRIVER=mysql`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`
   - `SESSION_SECRET`: a long random string that stays the same between deploys (changing it signs everyone out)
   - `TRUST_PROXY=loopback` (or `1`): the app sits behind Hostinger's proxy, so this lets it see each visitor's address for the wrong-password limits, and mark cookies secure over HTTPS. Check the account log after a few wrong passwords: if every pause shows the same internal address, this needs changing.
   - `PORT` is set by Hostinger; leave it.
4. **Deploy.** Visit the site: a new database goes to `/setup`.

The PHP app's FTP workflow isn't needed: Hostinger builds and deploys the Node app from GitHub itself.

Hostinger starts the app through LiteSpeed's `lsnode.js`, which `require()`s the entry file. Node can `require()` an ES module only if nothing it loads uses top-level `await`, so `src/server.ts` keeps its startup in an async `main()`: a top-level `await` anywhere in the app makes every request answer 503, with `ERR_REQUIRE_ASYNC_MODULE` in the app's *Runtime logs*. Check those logs first when the site won't come up.

Not yet checked against a real Hostinger account: which proxy setting it needs.

## Configuration

Everything is read from environment variables (`src/config.ts`); locally a `.env` file next to `package.json` can hold them, and real environment variables win over it.

| Variable | Default | |
| --- | --- | --- |
| `DB_DRIVER` | `mysql` | `mysql` or `sqlite` |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | `localhost`, `3306` | MySQL / MariaDB |
| `SQLITE_PATH` | `storage/quartermaster.sqlite` | `:memory:` for a throwaway database |
| `SESSION_SECRET` | random, with a warning | signs the session cookie |
| `PORT` | `3000` | |
| `BASE_PATH` | none | for an app in a sub-folder, e.g. `/quartermaster` |
| `TRUST_PROXY` | off | Express's `trust proxy`: `loopback`, a hop count, `true`, or addresses |
| `CLIENT_IP_HEADER` | none | a CDN's real-address header, e.g. `cf-connecting-ip` |
| `PASSWORD_COST` | 10 (PHP's default) | bcrypt cost; the tests use 4 |
| `CAMPAIGN_NAME` | none | names the campaign upgrade 002 makes |
| `DEBUG` | off | show error details |

## Differences from the PHP app

- **Upgrades run when the app starts**, not on each request (a deploy restarts a Node app). An empty MySQL database also gets the schema, which the PHP app left to phpMyAdmin.
- **Loot is this app's own** (upgrades 014 and 015): its tables (`loot`, `loot_items`, `loot_claims`, `loot_box`) are new, and the PHP app, which stops at upgrade 013, ignores them. A database both apps share keeps working in both, but loot only shows here.
- **Sessions are stored in the database**, in a `qm_sessions` table the app creates. It isn't part of the PHP schema and the PHP app ignores it, so both can share a database, though a session signed in on one isn't signed in on the other.
- **The proxy is configured with `TRUST_PROXY`** as well as `CLIENT_IP_HEADER` (the PHP app's `client_ip_header`), since a Node app on Hostinger sits behind a proxy where the PHP app didn't.
- **Config is environment variables** instead of `app/config.php`.
- **Forms are parsed the way PHP parses them** (`src/http/form.ts`): `name[]` appends, `name[key]` keeps its key (a character's id in `pct[12]`), and a plain name posted twice keeps the last. Express's usual `qs` parser renumbers keyed lists, which loses those ids.
- **The SRD data is JSON** in `data/`, converted from the PHP app's data files: the spell lists, read when a scroll's notes ask for suggestions, and the gear and magic items the admin loads, one named object per item.

## Project layout

```
src/server.ts      starts the app: loads .env, opens the database, listens on PORT
src/app.ts         the Express app: security headers, assets, sessions, each request's Ctx, then the router
src/routes.ts      every route, on an Express Router
src/config.ts      reads the environment
src/db/            MySQL and SQLite connections (one per request, like PHP's PDO), schema and upgrades
src/http/          the per-request context (redirects, pages, fragments, toasts, CSRF, input) and the session store
src/auth/          passwords and their limits, signing in and out, the require* guards
src/repo/          the shared queries, from the PHP app's lib/repo.php, by area
src/handlers/      one file per area of pages
src/views/         typed views; layout.ts is the page shell
src/lib/           html templates, money, text helpers
data/              the SRD spell lists and items, as JSON
sql/               schema.mysql.sql, schema.sqlite.sql and upgrade-001 to 013, unchanged from the PHP app; upgrade-014 and 015 (loot) are this app's own
public/assets/     CSS, app.js (an ES module), htmx, fonts and the SRD notices
test/              Vitest tests, and fixtures/
```

### How a request runs

`app.ts` gives each request a `Ctx` (`src/http/context.ts`, kept in `res.locals.ctx`) holding the request, the response, a database connection of its own and the config. `src/routes.ts` registers each route on an Express `Router`; its `run()` adapter checks a POST's CSRF token, then calls the handler, an `async (ctx, ...ids) => void` given the route's `:id` as a number (`router.param('id')` lets only whole numbers through). `ctx.redirect()`, `ctx.page()`, `ctx.fragment()`, `ctx.htmxFail()` and `ctx.abort()` send the response and throw `Halt`, which `run()` catches, so code after them never runs. A path the router has under another method answers 405, anything else 404. A refusal meant for the person is a `UserError`, shown as a toast or flash; database errors are `DbError`.

On MySQL, a request's connection is taken from the pool on its first query and handed back when the response ends, so a transaction or `GET_LOCK()` covers everything the request does in between. SQLite shares one handle, and a mutex keeps one request's transaction from interleaving with another's statements.

## License

MIT, as the PHP app. The SRD spell lists and items in `data/` keep their own licences (CC BY 4.0 for SRD 5.1, the OGL 1.0a for the 3.5e SRD), and `public/assets/srd-notices.txt` has the notices.
