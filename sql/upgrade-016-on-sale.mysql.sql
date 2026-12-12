-- Lets the DM put shelf lines on sale, which players see first in the shop. Nothing to do with the sales table, which
-- holds what players offer to sell.
-- Only this app has this table; the PHP app ignores it, and sells at the shelf price.
-- The app runs this itself. Importing it by hand via phpMyAdmin > Import works too.

-- A shelf line that's on sale. sale_price_cp is what it costs meanwhile, less than its price_cp in store_stock, or NULL
-- for one that's only featured, at its usual price.
CREATE TABLE IF NOT EXISTS stock_on_sale (
  stock_id      INT UNSIGNED NOT NULL PRIMARY KEY,
  sale_price_cp INT NULL,
  CONSTRAINT fk_on_sale_stock FOREIGN KEY (stock_id) REFERENCES store_stock(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
