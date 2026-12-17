-- Lets the DM show each player the other players' packs, on the player's Party page.
-- Only this app has this change.
-- The app runs this itself. By hand: sqlite3 storage/quartermaster.sqlite < sql/upgrade-019-open-packs.sqlite.sql   (run once)

-- 1 while the players can see each other's packs; 0, the default, keeps each pack to its own player and the DM.
-- The app checks for this column to tell whether the upgrade is done.
ALTER TABLE campaigns ADD COLUMN packs_open INTEGER NOT NULL DEFAULT 0
