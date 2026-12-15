-- Lets one player login play in several campaigns, a character in each, and lets players ask to join a campaign.
-- Only this app has these changes. The PHP app is retired: it would pick one of a login's characters at random.
-- The app runs this itself, with foreign keys off (see applyUpgrades in src/db/index.ts). By hand, once:
--   sqlite3 storage/quartermaster.sqlite "PRAGMA foreign_keys = OFF; .read sql/upgrade-018-multi-campaign.sqlite.sql"

-- A login has at most one character in each campaign, instead of one in all. SQLite can't drop a column's UNIQUE, so
-- the table is rebuilt ("Making Other Kinds Of Table Schema Changes" in the SQLite ALTER TABLE docs). Other tables'
-- keys keep pointing at the same ids. Columns are named, since databases upgraded from before campaigns have
-- campaign_id last.
CREATE TABLE characters_new (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id    INTEGER NOT NULL REFERENCES campaigns(id),
  user_id        INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  name           TEXT NOT NULL,
  class_label    TEXT NOT NULL DEFAULT '',
  coin_cp        INTEGER NOT NULL DEFAULT 0,
  carry_capacity REAL NOT NULL DEFAULT 150,
  created_at     TEXT NOT NULL
);
-- Carry the id counter over too, so the ids of characters deleted before this aren't handed out again.
INSERT INTO sqlite_sequence (name, seq) SELECT 'characters_new', seq FROM sqlite_sequence WHERE name = 'characters';
INSERT INTO characters_new (id, campaign_id, user_id, name, class_label, coin_cp, carry_capacity, created_at)
  SELECT id, campaign_id, user_id, name, class_label, coin_cp, carry_capacity, created_at FROM characters;
DROP TABLE characters;
ALTER TABLE characters_new RENAME TO characters;
CREATE UNIQUE INDEX uq_characters_user_campaign ON characters (user_id, campaign_id);
CREATE INDEX ix_characters_campaign ON characters (campaign_id);

-- What a player types to ask to join. The app makes one when the DM first opens Party & logins, and a new one when the
-- DM asks for it, which stops the old one working. Stored uppercase.
ALTER TABLE campaigns ADD COLUMN join_code TEXT NULL;
CREATE UNIQUE INDEX uq_campaigns_join_code ON campaigns (join_code);

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- A player login asking to join a campaign as character_name. pending waits on the DM; accepting makes the character
-- and deletes the request. declined stays, so the player sees it, until they dismiss it or ask again.
CREATE TABLE IF NOT EXISTS join_requests (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id    INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL,
  note           TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','declined')),
  created_at     TEXT NOT NULL,
  decided_at     TEXT NULL,
  UNIQUE (user_id, campaign_id)
);
CREATE INDEX ix_join_requests_campaign ON join_requests (campaign_id, status)
