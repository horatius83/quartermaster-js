-- Quartermaster schema for MySQL 8 / MariaDB 10.4+
-- Import this once (e.g. via phpMyAdmin > Import) into an empty database.

SET NAMES utf8mb4;

CREATE TABLE users (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(50)  NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role          ENUM('admin','dm','player') NOT NULL,
  -- Goes up with every new password; sessions signed in under an older value are signed out.
  session_version INT UNSIGNED NOT NULL DEFAULT 0,
  created_at    DATETIME NOT NULL,
  UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Recent wrong passwords, by the name tried and the address they came from, so guessing can be slowed.
CREATE TABLE login_attempts (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username   VARCHAR(50) NOT NULL,
  ip         VARCHAR(45) NOT NULL,
  created_at DATETIME NOT NULL,
  KEY ix_login_attempts_created (created_at),
  KEY ix_login_attempts_ip (ip, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each campaign has its own party, stores and history. The item catalog is shared by all of them.
-- owner_user_id is the DM running it, and only that DM sees it. A DM who still has campaigns can't be deleted.
-- ruleset is the system it plays (see CAMPAIGN_RULESETS in lib/repo.php). It decides the catalog items it uses and never changes, except that a campaign from before systems has ruleset_open = 1 and can set it once.
-- With shared_purse = 1 the party pools its coin in purse_cp (its characters' own coin_cp stays 0) and shares party_items.
CREATE TABLE campaigns (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_user_id INT UNSIGNED NULL,
  name          VARCHAR(100) NOT NULL,
  ruleset       VARCHAR(10) NOT NULL DEFAULT '5e',
  ruleset_open  TINYINT(1) NOT NULL DEFAULT 0,
  shared_purse  TINYINT(1) NOT NULL DEFAULT 0,
  purse_cp      INT NOT NULL DEFAULT 0,
  created_at    DATETIME NOT NULL,
  KEY ix_campaigns_owner (owner_user_id),
  CONSTRAINT fk_campaigns_owner FOREIGN KEY (owner_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Upgrade 018 swaps the one-character-per-login key below for one character per login in each campaign.
CREATE TABLE characters (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campaign_id    INT UNSIGNED NOT NULL,
  user_id        INT UNSIGNED NULL,
  name           VARCHAR(100) NOT NULL,
  class_label    VARCHAR(100) NOT NULL DEFAULT '',
  coin_cp        INT NOT NULL DEFAULT 0,
  carry_capacity DECIMAL(8,2) NOT NULL DEFAULT 150,
  created_at     DATETIME NOT NULL,
  UNIQUE KEY uq_characters_user (user_id),
  KEY ix_characters_campaign (campaign_id),
  CONSTRAINT fk_characters_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id),
  CONSTRAINT fk_characters_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE categories (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name       VARCHAR(50) NOT NULL,
  slug       VARCHAR(50) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- An item belongs to one system, so each system can have its own Longsword, and a campaign only sees its own system's.
CREATE TABLE items (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ruleset     VARCHAR(10) NOT NULL DEFAULT '5e',
  name        VARCHAR(150) NOT NULL,
  category_id INT UNSIGNED NOT NULL,
  weight      DECIMAL(8,2) NOT NULL DEFAULT 0,
  price_cp    INT NOT NULL DEFAULT 0,
  description TEXT NULL,
  UNIQUE KEY uq_items_ruleset_name (ruleset, name),
  CONSTRAINT fk_items_category FOREIGN KEY (category_id) REFERENCES categories(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The DM's labels on an item ("simple", "ranged"). The app lowercases them before saving; the binary collation
-- keeps tags apart exactly as the app does, so "café" and "cafe" can sit on one item.
CREATE TABLE item_tags (
  item_id INT UNSIGNED NOT NULL,
  tag     VARCHAR(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (item_id, tag),
  CONSTRAINT fk_item_tags_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE inventory (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  character_id INT UNSIGNED NOT NULL,
  item_id      INT UNSIGNED NOT NULL,
  quantity     INT NOT NULL DEFAULT 1,
  notes        VARCHAR(255) NOT NULL DEFAULT '',
  KEY ix_inventory_character (character_id),
  CONSTRAINT fk_inventory_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  CONSTRAINT fk_inventory_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The party stash: items any character in a shared-purse campaign can put in or take out, stacked like a pack.
CREATE TABLE party_items (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT UNSIGNED NOT NULL,
  item_id     INT UNSIGNED NOT NULL,
  quantity    INT NOT NULL DEFAULT 1,
  notes       VARCHAR(255) NOT NULL DEFAULT '',
  KEY ix_party_items_campaign (campaign_id),
  CONSTRAINT fk_party_items_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
  CONSTRAINT fk_party_items_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stores (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT UNSIGNED NOT NULL,
  name        VARCHAR(100) NOT NULL,
  kind        VARCHAR(100) NOT NULL DEFAULT '',
  blurb       VARCHAR(1000) NOT NULL DEFAULT '',
  is_open     TINYINT(1) NOT NULL DEFAULT 0,
  restricted  TINYINT(1) NOT NULL DEFAULT 0,
  created_at  DATETIME NOT NULL,
  KEY ix_stores_campaign (campaign_id),
  CONSTRAINT fk_stores_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who may shop in a store with restricted = 1 (none of its rows: nobody). Every character may shop in the others.
CREATE TABLE store_access (
  store_id     INT UNSIGNED NOT NULL,
  character_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (store_id, character_id),
  CONSTRAINT fk_access_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT fk_access_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What share of a store's prices a character pays, where it isn't 100% (120 = a fifth more, 90 = a tenth off).
CREATE TABLE store_prices (
  store_id     INT UNSIGNED NOT NULL,
  character_id INT UNSIGNED NOT NULL,
  price_pct    INT NOT NULL DEFAULT 100,
  PRIMARY KEY (store_id, character_id),
  CONSTRAINT fk_price_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT fk_price_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A shelf line. The same item can be stocked more than once with different notes ("Spell: Magic Missile"),
-- which go with it into carts and packs. Notes match exactly, as in SQLite, and are short enough for the unique key
-- to fit older MySQL's 767-byte limit on an indexed column. quantity NULL = unlimited stock.
-- With restricted = 1 only the characters in stock_viewers see it.
CREATE TABLE store_stock (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  store_id   INT UNSIGNED NOT NULL,
  item_id    INT UNSIGNED NOT NULL,
  notes      VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  price_cp   INT NOT NULL DEFAULT 0,
  quantity   INT NULL,
  restricted TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_stock_store_item_notes (store_id, item_id, notes),
  CONSTRAINT fk_stock_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  CONSTRAINT fk_stock_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_viewers (
  stock_id     INT UNSIGNED NOT NULL,
  character_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (stock_id, character_id),
  CONSTRAINT fk_viewer_stock FOREIGN KEY (stock_id) REFERENCES store_stock(id) ON DELETE CASCADE,
  CONSTRAINT fk_viewer_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE carts (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  character_id INT UNSIGNED NOT NULL,
  store_id     INT UNSIGNED NOT NULL,
  status       ENUM('open','submitted','approved','declined') NOT NULL DEFAULT 'open',
  player_note  VARCHAR(500) NOT NULL DEFAULT '',
  dm_note      VARCHAR(500) NOT NULL DEFAULT '',
  created_at   DATETIME NOT NULL,
  submitted_at DATETIME NULL,
  decided_at   DATETIME NULL,
  -- The share of the store's prices the character paid when they sent it (see store_prices).
  price_pct    INT NOT NULL DEFAULT 100,
  KEY ix_carts_status (status),
  KEY ix_carts_character_store (character_id, store_id),
  CONSTRAINT fk_carts_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  CONSTRAINT fk_carts_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE cart_items (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  cart_id       INT UNSIGNED NOT NULL,
  item_id       INT UNSIGNED NOT NULL,
  notes         VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  quantity      INT NOT NULL DEFAULT 1,
  unit_price_cp INT NOT NULL DEFAULT 0,
  -- The shelf price the line was added at, once the DM has haggled unit_price_cp, or NULL while it costs that.
  list_price_cp INT NULL,
  UNIQUE KEY uq_cart_item_notes (cart_id, item_id, notes),
  CONSTRAINT fk_cart_items_cart FOREIGN KEY (cart_id) REFERENCES carts(id) ON DELETE CASCADE,
  CONSTRAINT fk_cart_items_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A player's offer to sell a stack from their pack (character + item + notes, as add_to_inventory stacks them).
-- pending waits on the DM; countered waits on the player, at offer_cp. Coin and items only move when it is sold:
-- at offer_cp when the player accepts the counter-offer, at asking_cp when the DM accepts, recorded in sold_cp.
-- All prices are for the whole lot, not each.
CREATE TABLE sales (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  character_id INT UNSIGNED NOT NULL,
  item_id      INT UNSIGNED NOT NULL,
  notes        VARCHAR(255) NOT NULL DEFAULT '',
  quantity     INT NOT NULL DEFAULT 1,
  asking_cp    INT NOT NULL DEFAULT 0,
  offer_cp     INT NULL,
  sold_cp      INT NULL,
  status       ENUM('pending','countered','sold','rejected','declined') NOT NULL DEFAULT 'pending',
  player_note  VARCHAR(500) NOT NULL DEFAULT '',
  dm_note      VARCHAR(500) NOT NULL DEFAULT '',
  created_at   DATETIME NOT NULL,
  countered_at DATETIME NULL,
  decided_at   DATETIME NULL,
  KEY ix_sales_character (character_id, status),
  CONSTRAINT fk_sales_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  CONSTRAINT fk_sales_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Notes players send the DM: asking for an item, a question, a comment. Open until the DM closes it, with or without
-- a reply; reply_seen_at is when the player first saw the reply, so their Requests link shows a badge until then.
CREATE TABLE requests (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  character_id  INT UNSIGNED NOT NULL,
  body          VARCHAR(2000) NOT NULL,
  status        ENUM('open','closed') NOT NULL DEFAULT 'open',
  dm_reply      VARCHAR(1000) NOT NULL DEFAULT '',
  created_at    DATETIME NOT NULL,
  closed_at     DATETIME NULL,
  reply_seen_at DATETIME NULL,
  KEY ix_requests_character (character_id, status),
  CONSTRAINT fk_requests_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every change to a pack or purse. quantity and coin_cp are signed deltas.
-- character_name, item_name and actor_name are copied in so the history survives renames and deletions.
-- party = 1 is a change to the party purse or stash, with no character.
CREATE TABLE inventory_log (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campaign_id   INT UNSIGNED NULL,
  character_id  INT UNSIGNED NULL,
  character_name VARCHAR(100) NOT NULL DEFAULT '',
  party         TINYINT(1) NOT NULL DEFAULT 0,
  actor_user_id INT UNSIGNED NULL,
  actor_name    VARCHAR(50)  NOT NULL DEFAULT '',
  action        VARCHAR(20)  NOT NULL,
  item_id       INT UNSIGNED NULL,
  item_name     VARCHAR(150) NOT NULL DEFAULT '',
  notes         VARCHAR(255) NOT NULL DEFAULT '',
  quantity      INT NOT NULL DEFAULT 0,
  coin_cp       INT NOT NULL DEFAULT 0,
  detail        VARCHAR(255) NOT NULL DEFAULT '',
  created_at    DATETIME NOT NULL,
  KEY ix_inventory_log_campaign (campaign_id, id),
  KEY ix_inventory_log_character (character_id, id),
  CONSTRAINT fk_inventory_log_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
  CONSTRAINT fk_inventory_log_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every login created or deleted, and by whom. actor_name, username and role are copied in so the log survives deletions.
CREATE TABLE user_log (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_user_id INT UNSIGNED NULL,
  actor_name    VARCHAR(50)  NOT NULL DEFAULT '',
  action        VARCHAR(20)  NOT NULL,
  user_id       INT UNSIGNED NULL,
  username      VARCHAR(50)  NOT NULL DEFAULT '',
  role          VARCHAR(10)  NOT NULL DEFAULT '',
  detail        VARCHAR(255) NOT NULL DEFAULT '',
  created_at    DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
