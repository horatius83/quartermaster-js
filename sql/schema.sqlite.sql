-- SQLite schema for local development only (set 'driver' => 'sqlite' in config.php).
-- Mirrors schema.mysql.sql.

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','dm','player')),
  -- Goes up with every new password; sessions signed in under an older value are signed out.
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

-- Recent wrong passwords, by the name tried and the address they came from, so guessing can be slowed.
CREATE TABLE login_attempts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT NOT NULL COLLATE NOCASE,
  ip         TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_login_attempts_created ON login_attempts (created_at);
CREATE INDEX ix_login_attempts_ip ON login_attempts (ip, created_at);

-- Each campaign has its own party, stores and history. The item catalog is shared by all of them.
-- owner_user_id is the DM running it, and only that DM sees it. A DM who still has campaigns can't be deleted.
-- ruleset is the system it plays (see CAMPAIGN_RULESETS in lib/repo.php). It decides the catalog items it uses and never changes, except that a campaign from before systems has ruleset_open = 1 and can set it once.
-- With shared_purse = 1 the party pools its coin in purse_cp (its characters' own coin_cp stays 0) and shares party_items.
CREATE TABLE campaigns (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id INTEGER NULL REFERENCES users(id),
  name          TEXT NOT NULL,
  ruleset       TEXT NOT NULL DEFAULT '5e',
  ruleset_open  INTEGER NOT NULL DEFAULT 0,
  shared_purse  INTEGER NOT NULL DEFAULT 0,
  purse_cp      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

-- Upgrade 018 swaps the one-character-per-login key below for one character per login in each campaign.
CREATE TABLE characters (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id    INTEGER NOT NULL REFERENCES campaigns(id),
  user_id        INTEGER NULL UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  name           TEXT NOT NULL,
  class_label    TEXT NOT NULL DEFAULT '',
  coin_cp        INTEGER NOT NULL DEFAULT 0,
  carry_capacity REAL NOT NULL DEFAULT 150,
  created_at     TEXT NOT NULL
);

CREATE TABLE categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  slug       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- An item belongs to one system, so each system can have its own Longsword, and a campaign only sees its own system's.
CREATE TABLE items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ruleset     TEXT NOT NULL DEFAULT '5e',
  name        TEXT NOT NULL COLLATE NOCASE,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  weight      REAL NOT NULL DEFAULT 0,
  price_cp    INTEGER NOT NULL DEFAULT 0,
  description TEXT NULL,
  UNIQUE (ruleset, name)
);

-- The DM's labels on an item ("simple", "ranged"), always lowercase.
CREATE TABLE item_tags (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  tag     TEXT NOT NULL,
  PRIMARY KEY (item_id, tag)
);

CREATE TABLE inventory (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  item_id      INTEGER NOT NULL REFERENCES items(id),
  quantity     INTEGER NOT NULL DEFAULT 1,
  notes        TEXT NOT NULL DEFAULT ''
);

-- The party stash: items any character in a shared-purse campaign can put in or take out, stacked like a pack.
CREATE TABLE party_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  item_id     INTEGER NOT NULL REFERENCES items(id),
  quantity    INTEGER NOT NULL DEFAULT 1,
  notes       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX ix_party_items_campaign ON party_items (campaign_id);

CREATE TABLE stores (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT '',
  blurb      TEXT NOT NULL DEFAULT '',
  is_open    INTEGER NOT NULL DEFAULT 0,
  restricted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Who may shop in a store with restricted = 1 (none of its rows: nobody). Every character may shop in the others.
CREATE TABLE store_access (
  store_id     INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (store_id, character_id)
);

-- What share of a store's prices a character pays, where it isn't 100% (120 = a fifth more, 90 = a tenth off).
CREATE TABLE store_prices (
  store_id     INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  price_pct    INTEGER NOT NULL DEFAULT 100,
  PRIMARY KEY (store_id, character_id)
);

-- A shelf line. The same item can be stocked more than once with different notes ("Spell: Magic Missile"),
-- which go with it into carts and packs. With restricted = 1 only the characters in stock_viewers see it.
CREATE TABLE store_stock (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id   INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  item_id    INTEGER NOT NULL REFERENCES items(id),
  notes      TEXT NOT NULL DEFAULT '',
  price_cp   INTEGER NOT NULL DEFAULT 0,
  quantity   INTEGER NULL,
  restricted INTEGER NOT NULL DEFAULT 0,
  UNIQUE (store_id, item_id, notes)
);

CREATE TABLE stock_viewers (
  stock_id     INTEGER NOT NULL REFERENCES store_stock(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (stock_id, character_id)
);

CREATE TABLE carts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  store_id     INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','approved','declined')),
  player_note  TEXT NOT NULL DEFAULT '',
  dm_note      TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL,
  submitted_at TEXT NULL,
  decided_at   TEXT NULL,
  -- The share of the store's prices the character paid when they sent it (see store_prices).
  price_pct    INTEGER NOT NULL DEFAULT 100
);

CREATE TABLE cart_items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  cart_id       INTEGER NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  item_id       INTEGER NOT NULL REFERENCES items(id),
  notes         TEXT NOT NULL DEFAULT '',
  quantity      INTEGER NOT NULL DEFAULT 1,
  unit_price_cp INTEGER NOT NULL DEFAULT 0,
  -- The shelf price the line was added at, once the DM has haggled unit_price_cp, or NULL while it costs that.
  list_price_cp INTEGER NULL,
  UNIQUE (cart_id, item_id, notes)
);

-- A player's offer to sell a stack from their pack (character + item + notes, as add_to_inventory stacks them).
-- pending waits on the DM; countered waits on the player, at offer_cp. Coin and items only move when it is sold:
-- at offer_cp when the player accepts the counter-offer, at asking_cp when the DM accepts, recorded in sold_cp.
-- All prices are for the whole lot, not each.
CREATE TABLE sales (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  item_id      INTEGER NOT NULL REFERENCES items(id),
  notes        TEXT NOT NULL DEFAULT '',
  quantity     INTEGER NOT NULL DEFAULT 1,
  asking_cp    INTEGER NOT NULL DEFAULT 0,
  offer_cp     INTEGER NULL,
  sold_cp      INTEGER NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','countered','sold','rejected','declined')),
  player_note  TEXT NOT NULL DEFAULT '',
  dm_note      TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL,
  countered_at TEXT NULL,
  decided_at   TEXT NULL
);
CREATE INDEX ix_sales_character ON sales (character_id, status);

-- Notes players send the DM: asking for an item, a question, a comment. Open until the DM closes it, with or without
-- a reply; reply_seen_at is when the player first saw the reply, so their Requests link shows a badge until then.
CREATE TABLE requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  character_id  INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  body          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  dm_reply      TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  closed_at     TEXT NULL,
  reply_seen_at TEXT NULL
);
CREATE INDEX ix_requests_character ON requests (character_id, status);

-- Every change to a pack or purse. quantity and coin_cp are signed deltas.
-- character_name, item_name and actor_name are copied in so the history survives renames and deletions.
-- party = 1 is a change to the party purse or stash, with no character.
CREATE TABLE inventory_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id   INTEGER NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  character_id  INTEGER NULL REFERENCES characters(id) ON DELETE SET NULL,
  character_name TEXT NOT NULL DEFAULT '',
  party         INTEGER NOT NULL DEFAULT 0,
  actor_user_id INTEGER NULL,
  actor_name    TEXT NOT NULL DEFAULT '',
  action        TEXT NOT NULL,
  item_id       INTEGER NULL,
  item_name     TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  quantity      INTEGER NOT NULL DEFAULT 0,
  coin_cp       INTEGER NOT NULL DEFAULT 0,
  detail        TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);
CREATE INDEX ix_inventory_log_campaign ON inventory_log (campaign_id, id);
CREATE INDEX ix_inventory_log_character ON inventory_log (character_id, id);

-- Every login created or deleted, and by whom. actor_name, username and role are copied in so the log survives deletions.
CREATE TABLE user_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER NULL,
  actor_name    TEXT NOT NULL DEFAULT '',
  action        TEXT NOT NULL,
  user_id       INTEGER NULL,
  username      TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT '',
  detail        TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);

INSERT INTO categories (name, slug, sort_order) VALUES
  ('Weapon', 'weapon', 1),
  ('Armor', 'armor', 2),
  ('Ammunition', 'ammunition', 3),
  ('Consumable', 'consumable', 4),
  ('Adventuring Gear', 'gear', 5),
  ('Tool', 'tool', 6),
  ('Magic Item', 'magic', 7),
  ('Treasure', 'treasure', 8),
  -- Services (a night at the inn, a healer's spell) are bought like items but never go into a pack.
  ('Service', 'service', 9);
