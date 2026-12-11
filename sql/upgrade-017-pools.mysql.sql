-- Lets a party pool coin on a purchase: a player asks for help with their cart, and the others promise some of its cost.
-- Only this app has these tables; the PHP app ignores them.
-- The app runs this itself and finishes it if it was interrupted. Importing it by hand via phpMyAdmin > Import works too.

-- A cart whose player asked the party to chip in. The others see what's in it, whatever they can see in its shop.
CREATE TABLE IF NOT EXISTS cart_pools (
  cart_id    INT UNSIGNED NOT NULL PRIMARY KEY,
  created_at DATETIME NOT NULL,
  CONSTRAINT fk_cart_pools_cart FOREIGN KEY (cart_id) REFERENCES carts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- What a character promised toward a cart. Coin moves only when the DM approves it, and then amount_cp is what they paid.
CREATE TABLE IF NOT EXISTS cart_pledges (
  cart_id      INT UNSIGNED NOT NULL,
  character_id INT UNSIGNED NOT NULL,
  amount_cp    INT NOT NULL,
  created_at   DATETIME NOT NULL,
  PRIMARY KEY (cart_id, character_id),
  CONSTRAINT fk_cart_pledges_pool FOREIGN KEY (cart_id) REFERENCES cart_pools(cart_id) ON DELETE CASCADE,
  CONSTRAINT fk_cart_pledges_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
