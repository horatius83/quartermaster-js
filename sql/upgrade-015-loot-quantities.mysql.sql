-- Lets a player claim part of a stack of loot: 2 of the 4 potions.
-- Only this app has these tables; the PHP app ignores them.
-- The app runs this itself. Importing it by hand via phpMyAdmin > Import works too.

-- How many of the stack they want. NULL is all of it: every claim from before this upgrade, and what a pass holds.
ALTER TABLE loot_claims ADD COLUMN quantity INT NULL AFTER choice
