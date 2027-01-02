# quartermaster-js

An Express + TypeScript port of [Quartermaster](https://github.com/horatius83/quartermaster), a small web app for running a tabletop RPG's economy: the DM keeps every player's pack and purse, opens shops with their own stock, and approves what players put in their carts.

The PHP app's README describes how the app behaves (money, carts, sales, the party purse, campaigns, logins). This port keeps that behaviour, the same database schema and the same htmx front end, so it could take over the PHP app's existing database. The PHP app is retired now, and from upgrade 018 (players in several campaigns) the database is this app's alone: the PHP app shouldn't be pointed at it again.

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
| Admin: dashboard counts, Users (add, delete, reset a DM's or a player's password, hand a campaign to another DM), Account log | ported |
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
| DM → Item catalog per campaign: the system's catalog is a template, each campaign keeps its own price, weight and description for any item (with Reset), and the items a DM adds are their campaign's own | new |
| DM → Cart review: approve (paying from the purse or the party purse, filling the pack, lowering the stock), decline with a note, change a quantity or haggle a price in place, refusing a cart that changed since the page showed it | ported |
| DM → Sale offers: accept the asking price, counter or change a counter-offer, reject or withdraw | ported |
| Player → Shops: the stores open to them, wares filtered by category and tag at the prices they pay, the cart (add, − / +, send to the DM with a note, withdraw to change it) | ported |
| Player → My pack: the pack and purse, offering stacks for sale, withdrawing an offer, accepting or declining a counter-offer, giving things to another player in the party, putting things in and taking them from the party stash, their orders | ported |
| DM → Player requests: reply (closing the request) or close without one | ported |
| Player → Requests: write to the DM (up to 20 waiting), withdraw one, see replies marked New once | ported |
| Services (new here, not in the PHP app): catalog items in the Service category, stocked and bought like any other, charged to the purse and kept in the history, never put in a pack | added |

New in this app, with no PHP counterpart:

| Area | State |
| --- | --- |
| DM → Loot: fill a haul with coin and items, then give it all to one character, or split its coin evenly and let the party claim its items. Give each item to who should have it, writing how many of a stack each character gets, roll between rival claims, or put it in the loot box. Sell from the loot box, the proceeds split evenly, to one character, or in shares the DM writes (into the party purse while it's shared) | new |
| Player → My pack: − / + on each stack, to use things up and put them back. A bundle of ammunition the catalog sells as one item, such as “Arrows (20)”, goes in the pack as 20 single Arrows, to use, give or sell one at a time. Sort the pack by clicking the Item, Category or Weight heading (descending first, then ascending on a second click, with an arrow on the sorted column; remembered until signing out), and pin things to keep them at the top, highlighted, whichever way it's sorted; a pin stays when the last one is used up and put back | new |
| Player → Loot: claim an item (as many of a stack as they like) or send it to the loot box, change their mind until the DM hands it out, see rival claims and the loot box | new |
| DM → Player inventories: put many items in a character's pack at once from a CSV file. Each line is matched to the catalog before anything goes in; one that isn't there can use a close match, another item found by searching, or be added to the catalog. An import left before it's added, here or in the item catalog, can be carried on with from the page it started on, in the same browser tab | new |
| DM → Item catalog: add many items at once from a CSV file, checked and corrected on a page of their own first. Names the catalog already has are left out unless they're renamed, so an import never changes an item | new |
| Player → My pack: export it as a CSV file, which a DM can import into another pack | new |
| DM → Stores: put shelf lines on sale, each with a lower sale price or just featured at its usual one. Carts not sent yet follow the price; carts already sent keep theirs | new |
| Player → Shops: what's on sale comes first, in a panel of its own above the other wares, with the price it was | new |
| Players in several campaigns: one login plays a character in each campaign it's in, and picks which one to play on its Campaigns page; the top bar shows which. A DM still gives a new player a login with their first character. A player with a login already asks to join another campaign with its join code (on the DM's Party & logins, where the DM can make a new one), naming their character and adding a note; that campaign's DM lets them in, renaming the character or setting its class if they like, or declines, which the player sees until they dismiss it. Usernames stay unique; character names needn't be. Players change their own passwords. A DM can reset a player's only while all of that player's characters are in the DM's own campaigns; otherwise the admin does it. Removing a character keeps the login if it plays elsewhere or is waiting to join somewhere | new |
| DM → Campaigns: let a campaign's players see each other's packs, or keep each pack private (the default). Player → Party, shown while they can: what each other player carries and how much it weighs, to look at only; their coin stays private | new |
| DM → Player inventories: pick who sees each character's pack, under **Who can see this pack**: as the campaign is set (the default), every player, or only the players ticked. It wins over the campaign's switch either way, and is how to show players a character without a login, such as a ship only its quartermaster sees | new |
| Player → Chip in: ask the party to help pay for a cart, and follow each one asked for, with a link to its shop and how much is left to cover; or promise coin toward someone else's, even at a shop or for an item they can't see themselves. Nothing leaves a purse until the DM approves the cart; then each share goes to the buyer, who pays at their own price. If the cart ends up costing less than was promised, everyone pays proportionally less. Not needed, so hidden, while the party shares a purse | new |

## Stack

- **Express 5** on Node, written in **TypeScript** (compiled to `dist/` with `tsc`).
- **htmx 4** and the original CSS and fonts, served from `public/assets`, with `app.js` (the few helpers alongside htmx) as an ES module.
- **Express's own Router**, one per feature area (`src/routes/`): `r.get('/dm/stores/:id', dmOnly, stores.dmStore)` and the like, with a small adapter that hands each handler the request's `Ctx`. Every route names its guard (`src/auth/guards.ts`: `anyone`, `signedIn`, `adminOnly`, `dmOnly`, `dmWithoutCampaign`, `playerLogin` or `playerOnly`), which runs before the handler and leaves the signed-in login and a player's character on the `Ctx` as `ctx.user` and `ctx.character` (the one in the campaign the player is playing; `playerLogin` lets in a player with none yet). `test/routes.test.ts` asks every route as each kind of login to check each has the right one.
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

[Vitest](https://vitest.dev) runs unit tests for the money, text, HTML and database helpers, and integration tests that drive the whole app over HTTP with [supertest](https://github.com/ladjs/supertest), each on its own in-memory SQLite database (`test/helpers.ts` builds it and signs in a DM). They cover setup, signing in, the wrong-password limits and their account-log entries, CSRF, htmx error toasts, changing a password signing out other sessions, every Campaigns action and the party purse's pooling and splitting, every Party & logins action, the admin's logins, hand-overs and paged account log, the DM dashboard, every Player inventories and party stash action with its history entries, the catalog suggestions, the DM's and players' history pages, every Stores, shelf, sale and Item catalog action, every Cart review and Sale offers action with the coin, stock, pack and history they change, every Loot and loot box action on both sides with the coin and history they move, chipping in on a cart from asking to settling, the player's shop, cart and My pack, the Party page and the DM's switch for it, both sides of requests, loading the SRD items (each status the dashboard shows, skipping a DM's own item, tidying and moving old rows, the refusals) and the catalog's notice, the spell suggestions and the PHP-style form parser. `test/db.test.ts` also upgrades a database from before campaigns, using the PHP repository's fixture. `npm run typecheck` checks the types, both test suites included, and `npm run lint` runs [oxlint](https://oxc.rs), which among other things catches a promise nobody awaits: `ctx.abort()` without `await` would let the handler run on. The *Tests* workflow (`.github/workflows/tests.yml`) runs all of this on every pull request and on `main` after each merge, with a build, the end-to-end tests and the MySQL and MariaDB tests below.

### MySQL and MariaDB

`npm test` uses SQLite. `npm run test:mysql` runs the tests that use a database again on throwaway MySQL 8.4 and MariaDB 11.4 containers, and needs only Docker and `npm install`. Arguments after `--` go to Vitest, e.g. `npm run test:mysql -- test/mysql`. Every test gets a database of its own, and the containers are removed afterwards.

`test/mysql/` adds what only those servers can show: upgrading the PHP app's first version of the database to exactly the structure a new one gets, with its data kept, including after being cut short at each statement of each upgrade and with several copies of the app starting at once; the upgrades that are safe to import again by hand; the collations and column sizes that tags, names, notes, requests and prices rely on; and shelves and carts changing at once without a deadlock.

Connecting with and without TLS, and MariaDB 10.11, were only checked by hand. So was chipping in with promises, approvals and switches to a shared purse all arriving at once, on MySQL 8.4 and MariaDB 11.4.

### End-to-end tests

[Playwright](https://playwright.dev) drives the app in Chromium and Firefox, with the PHP app's end-to-end suite ported scenario for scenario: signing in and who can see what, passwords and their limits, campaigns and their systems, the party and its purse, the DM's pack editing and the item suggestions, the catalog and its tags, stores, their shelves and copies, buying through a cart, selling from a pack, requests, pack history, the admin's pages and SRD loading, giving items to the rest of the party, and upgrading old databases.

```powershell
npx playwright install chromium   # once; add firefox for the Firefox runs
npm run test:e2e
```

`npm run test:e2e` runs Chromium; `npm run test:e2e:firefox` runs Firefox and `npm run test:e2e:all` both. Arguments after `--` go to Playwright, e.g. `npm run test:e2e -- test/e2e/shop.spec.ts --headed`. `npm run test:e2e:report` shows the last HTML report, with a trace of each failed test.

How the harness works (`test/e2e/harness/`):

- **One server per worker.** Playwright starts the app (`node --import tsx src/server.ts`) once for each of its workers, four by default (`QM_E2E_WORKERS` changes it), on ports 8199, 8200, … (`QM_E2E_PORT` moves the first), each on its own SQLite file in the temp folder (`/dev/shm` on Linux). Every setting is passed in, so a `.env` file doesn't change them. A port already in use stops the run rather than reusing whatever listens there.
- **A fresh database for every test.** Global setup builds two template databases with the app's own code: the demo seed (`harness/seed-demo.ts`: an admin, a DM, two campaigns, five players, a catalog and five stores) and an empty install. Before each test, the worker's database is overwritten from a template with SQLite's backup API, which works while the server holds the file open; the server's next query sees the new contents. That takes milliseconds, so tests run fully in parallel.
- **No test-only code in the app.** The alternative, one server switching databases on a request header, would put a database switch into the production app. Separate servers keep the app unchanged apart from one setting the PHP app had too, `SUGGEST_BROWSE_MAX`, which the tests lower to 4 so the demo's short categories reach "Show more". The checks that look at a database directly (upgrading old databases, the bundled SRD data, a hand-made session, misfiled SRD items) run the app's own modules inside the test process.

The specs are the PHP suite's, with the same scenarios and assertions. Services and loot, which the PHP app's suite didn't cover when it was ported, only have Vitest tests. The checks the PHP suite ran as PHP scripts are TypeScript here (`harness/harness.ts`) and return promises, so their tests `await` them. Where the port answers differently without the difference mattering (Express answers a cached asset's revalidation with `304 Not Modified`), the test says so in a comment.

On Windows, and in Docker there, Playwright's browsers sometimes hang for 30 seconds or more while closing a test's browser context, so that test fails at teardown after its steps passed ("Tearing down "context" exceeded the test timeout"). Firefox does it most, but Chromium does it too, more often under load. The PHP suite does the same on the same machine. Every run retries a failed test once, so a hang like this shows up as a *flaky* test in the report rather than failing the run; a test that fails twice is a real failure. Fewer workers (`$env:QM_E2E_WORKERS = 2`) make the hang rare. The *Tests* workflow runs both browsers on Linux, and keeps the traces of failed tests as `test-results` artifacts for 14 days.

## Deploying to Hostinger

This runs as a **Node.js Web App**, which needs a Business or Cloud web hosting plan (or a VPS). The settings follow [Hostinger's Express guide](https://docs.hostinger.com/node.js/overview-1/express).

1. **Create the database** in hPanel under *Databases → MySQL Databases*, and note its name, user and password. The app loads the schema into an empty database by itself on first start, so there's nothing to import. To keep the PHP app's data instead, point it at that database: the schema is the same, any missing upgrades run on start, and everyone's passwords still work.
2. **Add the app** in hPanel under *Websites → Add website → Node.js Apps*, importing this repository from GitHub. Use:
   - framework / application type: **Express**
   - Node version: **22** (or newer)
   - build command: **`npm run build`**; output directory: **`dist`**; entry file: **`dist/server.js`** (`npm start` runs the same)
3. **Set the environment variables** in the app's settings (see `.env.example` for all of them):
   - `DB_DRIVER=mysql`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`
   - Nothing more for the database if `DB_HOST` is `localhost`, or if the server is MariaDB. If the app won't start and its *Runtime logs* show `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, the database is MySQL 8 on another host: see [MySQL 8 without TLS](#mysql-8-without-tls).
   - `SESSION_SECRET`: a long random string that stays the same between deploys (changing it signs everyone out)
   - `TRUST_PROXY=loopback` (or `1`): the app sits behind Hostinger's proxy, so this lets it see each visitor's address for the wrong-password limits, and mark cookies secure over HTTPS. Check the account log after a few wrong passwords: if every pause shows the same internal address, this needs changing.
   - `PORT` is set by Hostinger; leave it.
4. **Deploy.** Visit the site: a new database goes to `/setup`.

### Every merge goes live

Hostinger builds and deploys the app from GitHub itself, so the PHP app's FTP upload isn't needed. It always deploys `main`, on every push, so merging a pull request deploys it. There are no releases to publish. To keep a broken build off the site:

- **Try it first.** Hostinger builds a preview of each pull request, and its bot links it in a comment. A new push rebuilds it, and closing the pull request deletes it. Check which database the previews use before changing anything there.
- **Merge only when the tests pass.** A branch protection rule on `main` (*Settings → Branches*) that requires the *Tests* workflow's checks enforces this: `test (22)`, `test (24)`, `End-to-end (chromium)`, `End-to-end (firefox)` and `MySQL and MariaDB`.
- **Roll back with a revert.** Reverting the merge on GitHub and merging the revert deploys the code as it was. The database isn't rolled back: an upgrade the reverted version ran stays, so make sure the older code still works with it before reverting one that brought an upgrade.

Hostinger starts the app through LiteSpeed's `lsnode.js`, which `require()`s the entry file. Node can `require()` an ES module only if nothing it loads uses top-level `await`, so `src/server.ts` keeps its startup in an async `main()`: a top-level `await` anywhere in the app makes every request answer 503, with `ERR_REQUIRE_ASYNC_MODULE` in the app's *Runtime logs*. Check those logs first when the site won't come up.

Not yet checked against a real Hostinger account: which proxy setting it needs, and whether its database server is MySQL or MariaDB.

## Configuration

Everything is read from environment variables (`src/config.ts`); locally a `.env` file next to `package.json` can hold them, and real environment variables win over it.

| Variable | Default | |
| --- | --- | --- |
| `DB_DRIVER` | `mysql` | `mysql` or `sqlite` |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | `localhost`, `3306` | MySQL / MariaDB |
| `DB_SSL` | off | TLS to MySQL / MariaDB. `true` checks the server's certificate and that it's for `DB_HOST`, which must be a name rather than an IP address; `verify-ca` checks only that `DB_SSL_CA` signed it |
| `DB_SSL_CA` | Node's own list | path to the certificate (PEM) of the authority to trust; `verify-ca` needs it |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | on when `DB_HOST` is `localhost`, `127.x.x.x` or `::1`, otherwise off | lets MySQL 8 sign the app in without TLS (see below) |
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

### MySQL 8 without TLS

MySQL 8 accounts use `caching_sha2_password` unless told otherwise. Without TLS, the first sign-in after the server starts needs the password encrypted with a key the server sends, and nothing proves the key is really the server's: anyone on the network between the two could send their own and recover the password. So the app accepts that key only from a database on the same machine. Anywhere else it stops at startup with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, or may start and then fail after the database next restarts, because MySQL skips this step while it remembers the account. MariaDB's usual accounts don't work this way and need none of these settings. To connect to MySQL 8 on another host, do one of these:

- **Use TLS (best).** Set `DB_SSL=true` if the server's certificate comes from a public authority and names `DB_HOST`. MySQL's self-made certificate does neither: copy `ca.pem` from the server's data directory, then set `DB_SSL=verify-ca` and `DB_SSL_CA` to its path. Use `verify-ca` only with an authority that signs certificates for your own servers: it accepts any certificate from that authority, so with a public one, or one a cloud provider shares between customers, someone else's certificate would pass.
- **Accept the risk.** Set `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true`, only where you trust everything between the app and the database, such as a private Docker network.

If `DB_HOST` is this machine but a forwarder here (`socat`, HAProxy) passes the connection on unencrypted to a database elsewhere, set `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=false`, as the app can't tell. An SSH tunnel is encrypted, so it's fine as it is.

## Differences from the PHP app

- **Upgrades run when the app starts**, not on each request (a deploy restarts a Node app). An empty MySQL database also gets the schema, which the PHP app left to phpMyAdmin.
- **Loot is this app's own** (upgrades 014 and 015): its tables (`loot`, `loot_items`, `loot_claims`, `loot_box`) are new, and the PHP app, which stops at upgrade 013, ignores them. A database both apps share keeps working in both, but loot only shows here.
- **Sales in a store are this app's own** (upgrade 016): its table, `stock_on_sale`, is new and the PHP app ignores it, selling at the shelf price. It isn't the `sales` table, which holds what players offer to sell.
- **Open carts follow the shelf's prices.** When the DM changes a price, it changes in the carts not sent yet, and a cart withdrawn from the DM comes back at today's prices. In the PHP app both keep the price an item was added at, until the player adds another or the DM changes the character's share of the prices. Carts already sent keep the prices they were sent at in both, and a price the DM haggled stays until the player changes that line.
- **Chipping in is this app's own** too (upgrade 017): the PHP app ignores its tables (`cart_pools`, `cart_pledges`), so a cart approved there is paid for by its buyer alone.
- **Sessions are stored in the database**, in a `qm_sessions` table the app creates. It isn't part of the PHP schema and the PHP app ignores it, so both can share a database, though a session signed in on one isn't signed in on the other.
- **The proxy is configured with `TRUST_PROXY`** as well as `CLIENT_IP_HEADER` (the PHP app's `client_ip_header`), since a Node app on Hostinger sits behind a proxy where the PHP app didn't.
- **Config is environment variables** instead of `app/config.php`.
- **Forms are parsed the way PHP parses them** (`src/http/form.ts`): `name[]` appends, `name[key]` keeps its key (a character's id in `pct[12]`), and a plain name posted twice keeps the last. Express's usual `qs` parser renumbers keyed lists, which loses those ids.
- **Ammunition goes in as single pieces**: the SRD sells ammunition by the bundle, each one catalog item. When a bundle goes in a pack or the party stash (bought, given, looted or moved; anything in the Ammunition category, or shuriken, whose name ends in a bare number, like “Arrows (20)”), it goes in as that many single items (“Arrows”), and the history says what it came as. The first time, the app adds the single item to that system's catalog, or uses the one already there. It gets an even share of the bundle's price and weight, rounded to a whole cp (at least 1) and 0.01 lb, so a cheap bundle's pieces can come to a little more than the bundle. Bundles a pack already held have an **Unpack** button instead of − / +, which the history calls “Unpacked”, stored as an `unpack` action the PHP app has no label for. If the catalog has a service by the single item's name, the bundle stays a bundle.
- **Each campaign's own catalog**: the SRD (and items from before upgrade 021) is a template every campaign of a system starts from. Changing an item's price, weight, description or tags, on the catalog page (price and weight also by changing Weight or Value on a give form), changes it for that campaign only, everywhere the item is held; the template's values show under it, and **Reset** puts them back. Template items keep their name and category and can't be deleted. Deleting a campaign deletes its own items too. Items a DM adds, on the catalog page or by typing a new name into a give or stock form, belong to their campaign alone; copying a store to another campaign gives that campaign its own copy of them. Upgrade 021 gives each item a DM added before it to the one campaign that used it, if only one did. A shelf line keeps the price it was stocked at. The PHP app knows nothing of this.
- **Services**: the catalog has a Service category (a night at the inn, a ferry ride, a healer's spell). A store stocks them like items and players add them to carts, but approving the cart only charges for them and logs them in the history ("Paid for a service"); nothing goes in the pack, and the give forms refuse them. The schema seeds the category, and the app adds it to an older database when it starts. The PHP app knows nothing of this: it would put a service it approves into the pack like any item.
- **The SRD data is JSON** in `data/`, converted from the PHP app's data files: the spell lists, read when a scroll's notes ask for suggestions, and the gear and magic items the admin loads, one named object per item.

## Project layout

```
src/server.ts      starts the app: loads .env, opens the database, listens on PORT
src/app.ts         the Express app: security headers, assets, sessions, each request's Ctx, then the router
src/routes.ts      mounts the feature routers, then the 404
src/routes/        one Express Router per area, alongside src/handlers/
src/config.ts      reads the environment
src/db/            MySQL and SQLite connections (one per request, like PHP's PDO), schema and upgrades
src/http/          the per-request context (redirects, pages, fragments, toasts, CSRF, input), router.ts (the adapter the
                   feature routers share) and the session store
src/auth/          passwords and their limits, signing in and out, the guards that say who may use each route
src/repo/          the queries, by area; layout.ts gathers what the page shell shows
src/handlers/      one file per area of pages: read the form, call repo/, answer
src/views/         typed views, pure functions of their data; layout.ts is the page shell
src/lib/           html templates, money, text helpers
data/              the SRD spell lists and items, as JSON
sql/               schema.mysql.sql, schema.sqlite.sql and upgrade-001 to 013, unchanged from the PHP app; upgrade-014 and 015 (loot), 016 (sales), 017 (chipping in), 018 (several campaigns) 019 (open packs), 020 (pinned items), 021 (each campaign's catalog) and 022 (who sees each pack) are this app's own
public/assets/     CSS, app.js (an ES module), htmx, fonts and the SRD notices
test/              Vitest tests, and fixtures/
test/mysql/        tests for MySQL and MariaDB alone, and what runs the suite on them (npm run test:mysql)
test/e2e/          Playwright tests and their harness; playwright.config.ts sits at the root
```

### How a request runs

`app.ts` gives each request a `Ctx` (`src/http/context.ts`, kept in `res.locals.ctx`) holding the request, the response, a database connection of its own and the config. Each feature area has its own Express `Router` in `src/routes/`, which `src/routes.ts` mounts; every route names a guard (`dmOnly`, `playerOnly` and the like, from `src/auth/guards.ts`). The shared `run()` adapter (`src/http/router.ts`) checks a POST's CSRF token, then runs the route's guard, which turns away anyone the route isn't for and leaves the signed-in login on `ctx.user` (and a player's character on `ctx.character`), then calls the handler, an `async (ctx, id) => void` given the route's `:id` as a number (`router.param('id')` lets only whole numbers through). `ctx.redirect()`, `ctx.page()`, `ctx.fragment()`, `ctx.htmxFail()` and `ctx.abort()` send the response and throw `Halt`, which `run()` catches, so code after them never runs. A path a feature router has under another method answers 405, anything else 404. A refusal meant for the person is a `UserError`: one a handler doesn't catch reaches `run()`, which shows it as a toast to htmx or an error page otherwise, and `ctx.orBack(path, fn)` shows it as a flash on the page the form came from instead. Database errors are `DbError`. Queries live in `src/repo/`: handlers read the form, may wrap repo calls in `ctx.transaction()`, and answer, and views only draw what they're given. A repo function that needs a transaction takes a `TxCtx` rather than a `Ctx`, and only `ctx.transaction((ctx) => …)` hands one out, so calling it outside one doesn't compile. `forUpdate`, which locks the rows a query reads, is only on a `TxCtx` too. A transaction that touches both a store's shelves and its carts calls `lockStore()` first, so on MySQL two of them queue up instead of deadlocking. The one exception is the session store, which queries its own table. `npm run lint` refuses `ctx.db` anywhere else, apart from the few files in `src/http/` and `src/app.ts` that open, hold and release the connection (listed in `.oxlintrc.json`); handlers use `ctx.transaction()` and `ctx.withLock()`. Pages are drawn inside the layout with the data `layoutData()` (`src/repo/layout.ts`) gathers, so views never query.

On MySQL, a request's connection is taken from the pool on its first query and handed back when its handler is done, so a transaction or `GET_LOCK()` covers everything the request does in between. The session store has a small pool of its own, since it needs a connection while a request still holds one: 14 connections at most, 10 for requests and 4 for sessions. A query that can't get a connection within 10 seconds fails, and the visitor gets an error page. SQLite shares one handle, and a mutex keeps one request's transaction from interleaving with another's statements.

## License

MIT, as the PHP app. The SRD spell lists and items in `data/` keep their own licences (CC BY 4.0 for SRD 5.1, the OGL 1.0a for the 3.5e SRD), and `public/assets/srd-notices.txt` has the notices.
