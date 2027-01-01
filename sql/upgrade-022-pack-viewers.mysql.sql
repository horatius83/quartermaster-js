-- Lets the DM pick who sees each character's pack on the player's Party page, such as a ship only its quartermaster sees.
-- Only this app has this change.
-- The app runs this itself. Importing it by hand via phpMyAdmin > Import works once; a second import stops at the
-- column that already exists.

SET NAMES utf8mb4;

-- Who sees the pack besides its own player and the DM: campaign, the default, follows campaigns.packs_open (which leaves
-- out characters with no login), everyone is every player, and chosen is the players in pack_viewers.
ALTER TABLE characters ADD COLUMN pack_access ENUM('campaign','everyone','chosen') NOT NULL DEFAULT 'campaign' AFTER carry_capacity;

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- The characters whose players see character_id's pack while its pack_access is chosen. No rows is nobody.
CREATE TABLE IF NOT EXISTS pack_viewers (
  character_id INT UNSIGNED NOT NULL,
  viewer_id    INT UNSIGNED NOT NULL,
  PRIMARY KEY (character_id, viewer_id),
  KEY ix_pack_viewers_viewer (viewer_id),
  CONSTRAINT fk_pack_viewers_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE,
  CONSTRAINT fk_pack_viewers_viewer FOREIGN KEY (viewer_id) REFERENCES characters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
