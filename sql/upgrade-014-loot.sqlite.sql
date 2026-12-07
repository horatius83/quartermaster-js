-- Adds loot: what the DM hands the party after a fight or a chest, and the loot box of what nobody wanted.
-- Only this app has these tables; the PHP app ignores them.
-- The app runs this itself. By hand: sqlite3 storage/quartermaster.sqlite < sql/upgrade-014-loot.sqlite.sql   (run once)

-- A haul. draft while the DM fills it; open once its coin is shared out and the party can claim its items; done once
-- every item has gone to someone or into the loot box. coin_cp is the coin it held, coin_detail who got it.
CREATE TABLE IF NOT EXISTS loot (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  coin_cp     INTEGER NOT NULL DEFAULT 0,
  coin_detail TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','done')),
  created_at  TEXT NOT NULL,
  opened_at   TEXT NULL,
  closed_at   TEXT NULL
);
CREATE INDEX IF NOT EXISTS ix_loot_campaign ON loot (campaign_id, status);

-- A stack in a haul. open until the DM gives it to someone (given, to given_to, whose name is copied into given_name)
-- or puts it in the loot box (boxed).
CREATE TABLE IF NOT EXISTS loot_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  loot_id    INTEGER NOT NULL REFERENCES loot(id) ON DELETE CASCADE,
  item_id    INTEGER NOT NULL REFERENCES items(id),
  quantity   INTEGER NOT NULL DEFAULT 1,
  notes      TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','given','boxed')),
  given_to   INTEGER NULL REFERENCES characters(id) ON DELETE SET NULL,
  given_name TEXT NOT NULL DEFAULT '',
  decided_at TEXT NULL
);
CREATE INDEX IF NOT EXISTS ix_loot_items_loot ON loot_items (loot_id);

-- What each player said about a stack in an open haul: they want it (claim), or it can go in the loot box (pass).
CREATE TABLE IF NOT EXISTS loot_claims (
  loot_item_id INTEGER NOT NULL REFERENCES loot_items(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  choice       TEXT NOT NULL CHECK (choice IN ('claim','pass')),
  created_at   TEXT NOT NULL,
  PRIMARY KEY (loot_item_id, character_id)
);

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- The loot box: what the party didn't want, stacked like the party stash, until the DM sells it.
CREATE TABLE IF NOT EXISTS loot_box (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  item_id     INTEGER NOT NULL REFERENCES items(id),
  quantity    INTEGER NOT NULL DEFAULT 1,
  notes       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_loot_box_campaign ON loot_box (campaign_id)
