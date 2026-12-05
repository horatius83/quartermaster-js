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

[Vitest](https://vitest.dev) runs unit tests for the money, text, HTML and database helpers, and integration tests that drive the whole app over HTTP with [supertest](https://github.com/ladjs/supertest), each on its own in-memory SQLite database (`test/helpers.ts` builds it and signs in a DM). They cover setup, signing in, the wrong-password limits and their account-log entries, CSRF, htmx error toasts, changing a password signing out other sessions, every Campaigns action and the party purse's pooling and splitting, every Party & logins action, the admin's logins, hand-overs and paged account log, the DM dashboard, every Player inventories and party stash action with its history entries, the catalog suggestions, the DM's and players' history pages, every Stores, shelf and Item catalog action, every Cart review and Sale offers action with the coin, stock, pack and history they change, the player's shop, cart and My pack, both sides of requests, loading the SRD items (each status the dashboard shows, skipping a DM's own item, tidying and moving old rows, the refusals) and the catalog's notice, the spell suggestions and the PHP-style form parser. `test/db.test.ts` also upgrades a database from before campaigns, using the PHP repository's fixture. `npm run typecheck` checks the types, both test suites included. The *Tests* workflow runs both, and a build, on every pull request.

The automated tests all use SQLite. The MySQL side (loading the schema into an empty database, sessions, the purse transactions, copying items to another system, the lockout log, a restart) was checked by hand against MySQL 8.4 in Docker; there's no automated MySQL run yet.

### End-to-end tests

[Playwright](https://playwright.dev) drives the app in Chromium and Firefox, with the PHP app's end-to-end suite ported scenario for scenario: signing in and who can see what, passwords and their limits, campaigns and their systems, the party and its purse, the DM's pack editing and the item suggestions, the catalog and its tags, stores, their shelves and copies, buying through a cart, selling from a pack, requests, pack history, the admin's pages and SRD loading, and upgrading old databases.

```powershell
npx playwright install chromium   # once; add firefox for the Firefox runs
npm run test:e2e
```

`npm run test:e2e` runs Chromium; `npm run test:e2e:firefox` runs Firefox and `npm run test:e2e:all` both. Arguments after `--` go to Playwright, e.g. `npm run test:e2e -- test/e2e/shop.spec.ts --headed`. `npm run test:e2e:report` shows the last HTML report, with a trace of each failed test.

How the harness works (`test/e2e/harness/`):

- **One server per worker.** Playwright starts the app (`node --import tsx src/server.ts`) once for each of its workers, four by default (`QM_E2E_WORKERS` changes it), on ports 8199, 8200, … (`QM_E2E_PORT` moves the first), each on its own SQLite file in the temp folder (`/dev/shm` on Linux). Every setting is passed in, so a `.env` file doesn't change them. A port already in use stops the run rather than reusing whatever listens there.
- **A fresh database for every test.** Global setup builds two template databases with the app's own code: the demo seed (`harness/seed-demo.ts`: an admin, a DM, two campaigns, five players, a catalog and five stores) and an empty install. Before each test, the worker's database is overwritten from a template with SQLite's backup API, which works while the server holds the file open; the server's next query sees the new contents. That takes milliseconds, so tests run fully in parallel.
- **No test-only code in the app.** The alternative, one server switching databases on a request header, would put a database switch into the production app. Separate servers keep the app unchanged apart from one setting the PHP app had too, `SUGGEST_BROWSE_MAX`, which the tests lower to 4 so the demo's short categories reach "Show more". The checks that look at a database directly (upgrading old databases, the bundled SRD data, a hand-made session, misfiled SRD items) run the app's own modules inside the test process.

The specs are the PHP suite's, with the same scenarios and assertions. The checks the PHP suite ran as PHP scripts are TypeScript here (`harness/harness.ts`) and return promises, so their tests `await` them. Where the port answers differently without the difference mattering (Express answers a cached asset's revalidation with `304 Not Modified`), the test says so in a comment.

On Windows, Playwright's browsers sometimes hang for 30 seconds or more while closing a test's browser context, so that test fails at teardown after its steps passed ("Tearing down "context" exceeded the test timeout"). Firefox does it most, but Chromium does it too, more often under load. The PHP suite does the same on the same machine. Every run retries a failed test once, so a hang like this shows up as a *flaky* test in the report rather than failing the run; a test that fails twice is a real failure. Fewer workers (`$env:QM_E2E_WORKERS = 2`) make the hang rare. The *End-to-end tests* workflow (`.github/workflows/e2e.yml`) runs both browsers on Linux, and keeps the traces of failed tests as an artifact.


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

Not yet checked against a real Hostinger account: whether its build installs dev dependencies (the build needs `typescript`; if it says `tsc: not found`, move `typescript` into `dependencies`), and which proxy setting it needs.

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
| `SUGGEST_BROWSE_MAX` | 300 | how many items browsing a category on the give and stock forms lists at once (the end-to-end tests use 4) |
| `DEBUG` | off | show error details |

## Differences from the PHP app

- **Upgrades run when the app starts**, not on each request (a deploy restarts a Node app). An empty MySQL database also gets the schema, which the PHP app left to phpMyAdmin.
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
sql/               schema.mysql.sql, schema.sqlite.sql and upgrade-*.sql, unchanged from the PHP app
public/assets/     CSS, app.js (an ES module), htmx, fonts and the SRD notices
test/              Vitest tests, and fixtures/
test/e2e/          Playwright tests and their harness; playwright.config.ts sits at the root
```

### How a request runs

`app.ts` gives each request a `Ctx` (`src/http/context.ts`, kept in `res.locals.ctx`) holding the request, the response, a database connection of its own and the config. `src/routes.ts` registers each route on an Express `Router`; its `run()` adapter checks a POST's CSRF token, then calls the handler, an `async (ctx, ...ids) => void` given the route's `:id` as a number (`router.param('id')` lets only whole numbers through). `ctx.redirect()`, `ctx.page()`, `ctx.fragment()`, `ctx.htmxFail()` and `ctx.abort()` send the response and throw `Halt`, which `run()` catches, so code after them never runs. A path the router has under another method answers 405, anything else 404. A refusal meant for the person is a `UserError`, shown as a toast or flash; database errors are `DbError`.

On MySQL, a request's connection is taken from the pool on its first query and handed back when the response ends, so a transaction or `GET_LOCK()` covers everything the request does in between. SQLite shares one handle, and a mutex keeps one request's transaction from interleaving with another's statements.

## License

MIT, as the PHP app. The SRD spell lists and items in `data/` keep their own licences (CC BY 4.0 for SRD 5.1, the OGL 1.0a for the 3.5e SRD), and `public/assets/srd-notices.txt` has the notices.
