-- Lets a party pool coin on a purchase: a player asks for help with their cart, and the others promise some of its cost.
-- Only this app has these tables; the PHP app ignores them.
-- The app runs this itself. By hand: sqlite3 storage/quartermaster.sqlite < sql/upgrade-017-pools.sqlite.sql   (run once)

-- A cart whose player asked the party to chip in. The others see what's in it, whatever they can see in its shop.
CREATE TABLE IF NOT EXISTS cart_pools (
  cart_id    INTEGER PRIMARY KEY REFERENCES carts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- What a character promised toward a cart. Coin moves only when the DM approves it, and then amount_cp is what they paid.
CREATE TABLE IF NOT EXISTS cart_pledges (
  cart_id      INTEGER NOT NULL REFERENCES cart_pools(cart_id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  amount_cp    INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (cart_id, character_id)
)
