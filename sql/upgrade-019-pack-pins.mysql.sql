-- Lets a player pin things in their pack, so they stay at the top of My pack whichever way it's sorted.
-- Only this app has this table.
-- The app runs this itself. Importing it by hand via phpMyAdmin > Import works too.

SET NAMES utf8mb4;

-- A pinned stack, by character, item and notes, as packs stack them. It names the item rather than the stack, so it
-- stays pinned when the last one is used up and put back, or given away and handed back.
CREATE TABLE IF NOT EXISTS pack_pins (
  character_id INT UNSIGNED NOT NULL,
  item_id      INT UNSIGNED NOT NULL,
  notes        VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (character_id, item_id, notes),
  KEY ix_pack_pins_item (item_id),
  CONSTRAINT fk_pack_pins_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  CONSTRAINT fk_pack_pins_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
