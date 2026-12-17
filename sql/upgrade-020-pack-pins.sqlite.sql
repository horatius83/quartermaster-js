-- Lets a player pin things in their pack, so they stay at the top of My pack whichever way it's sorted.
-- Only this app has this table.
-- The app runs this itself. By hand: sqlite3 storage/quartermaster.sqlite < sql/upgrade-020-pack-pins.sqlite.sql   (run once)

-- A pinned stack, by character, item and notes, as packs stack them. It names the item rather than the stack, so it
-- stays pinned when the last one is used up and put back, or given away and handed back.
CREATE TABLE IF NOT EXISTS pack_pins (
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  item_id      INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  notes        TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (character_id, item_id, notes)
)
