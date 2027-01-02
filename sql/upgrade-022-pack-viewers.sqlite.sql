-- Lets the DM pick who sees each character's pack on the player's Party page, such as a ship only its quartermaster sees.
-- Only this app has this change.
-- The app runs this itself. By hand: sqlite3 storage/quartermaster.sqlite < sql/upgrade-022-pack-viewers.sqlite.sql   (run once)

-- Who sees the pack besides its own player and the DM: campaign, the default, follows campaigns.packs_open (which leaves
-- out characters with no login), everyone is every player, and chosen is the players in pack_viewers.
ALTER TABLE characters ADD COLUMN pack_access TEXT NOT NULL DEFAULT 'campaign' CHECK (pack_access IN ('campaign','everyone','chosen'));

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- The characters whose players see character_id's pack while its pack_access is chosen. No rows is nobody.
CREATE TABLE IF NOT EXISTS pack_viewers (
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  viewer_id    INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (character_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS ix_pack_viewers_viewer ON pack_viewers (viewer_id)
