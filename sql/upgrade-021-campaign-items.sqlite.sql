-- Lets each campaign set its own price, weight, description and tags for an item, and keeps the items a DM makes up
-- to their own campaign. The system's catalog (the SRD, and items added before this) becomes a template every campaign
-- starts from: a campaign's changes to it go in campaign_items (and campaign_item_tags), over the template's, and other
-- campaigns don't see them.
-- Only this app has these changes.
-- The app runs this itself, with foreign keys off (see applyUpgrades in src/db/index.ts). By hand, once:
--   sqlite3 storage/quartermaster.sqlite "PRAGMA foreign_keys = OFF; .read sql/upgrade-021-campaign-items.sqlite.sql"

-- owner_campaign_id is the campaign an item belongs to, or 0 for the template every campaign of its system shares. A
-- name is unique among a system's template items and each campaign's own. SQLite can't change the UNIQUE on items, so
-- the table is rebuilt with the same ids (as upgrade 018 does for characters). Dropping the table also forgets the
-- highest id ever used, which is kept so deleted ids aren't handed out again.
CREATE TABLE items_new (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  ruleset           TEXT NOT NULL DEFAULT '5e',
  owner_campaign_id INTEGER NOT NULL DEFAULT 0,
  name              TEXT NOT NULL COLLATE NOCASE,
  category_id       INTEGER NOT NULL REFERENCES categories(id),
  weight            REAL NOT NULL DEFAULT 0,
  price_cp          INTEGER NOT NULL DEFAULT 0,
  description       TEXT NULL,
  UNIQUE (ruleset, owner_campaign_id, name)
);
INSERT INTO items_new (id, ruleset, name, category_id, weight, price_cp, description)
  SELECT id, ruleset, name, category_id, weight, price_cp, description FROM items;
CREATE TEMP TABLE items_sequence_before_campaign_items AS SELECT seq FROM sqlite_sequence WHERE name = 'items';
DROP TABLE items;
ALTER TABLE items_new RENAME TO items;
CREATE INDEX IF NOT EXISTS ix_items_owner ON items (owner_campaign_id);
DELETE FROM sqlite_sequence WHERE name = 'items';
INSERT INTO sqlite_sequence (name, seq) SELECT 'items', seq FROM items_sequence_before_campaign_items;
DROP TABLE items_sequence_before_campaign_items;

-- A campaign's own tags for a template item, used instead of the template's while its campaign_items row has own_tags.
CREATE TABLE IF NOT EXISTS campaign_item_tags (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  tag         TEXT NOT NULL,
  PRIMARY KEY (campaign_id, item_id, tag)
);

-- A campaign's own values for a template item. A NULL column keeps the template's: a campaign that only changed the
-- price still sees a fix to the weight. A description of '' is the campaign's way of having none. own_tags is 1 when
-- the campaign's tags (in campaign_item_tags, maybe none) replace the template's.
-- The app checks for this table to tell whether the upgrade is done, so it comes last.
CREATE TABLE IF NOT EXISTS campaign_items (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  item_id     INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  weight      REAL NULL,
  price_cp    INTEGER NULL,
  description TEXT NULL,
  own_tags    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, item_id)
)
