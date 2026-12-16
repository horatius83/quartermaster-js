-- Lets the DM show each player the other players' packs, on the player's Party page.
-- Only this app has this change.
-- The app runs this itself. Importing it by hand via phpMyAdmin > Import works once; a second import stops at the
-- column that already exists.

-- 1 while the players can see each other's packs; 0, the default, keeps each pack to its own player and the DM.
-- The app checks for this column to tell whether the upgrade is done.
ALTER TABLE campaigns ADD COLUMN packs_open TINYINT(1) NOT NULL DEFAULT 0 AFTER join_code
