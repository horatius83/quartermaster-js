-- Adds loot: what the DM hands the party after a fight or a chest, and the loot box of what nobody wanted.
-- Only this app has these tables; the PHP app ignores them.
-- The app runs this itself and finishes it if it was interrupted. Importing it by hand via phpMyAdmin > Import works too.

-- A haul. draft while the DM fills it; open once its coin is shared out and the party can claim its items; done once
-- every item has gone to someone or into the loot box. coin_cp is the coin it held, coin_detail who got it.
CREATE TABLE IF NOT EXISTS loot (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT UNSIGNED NOT NULL,
  name        VARCHAR(100) NOT NULL,
  coin_cp     INT NOT NULL DEFAULT 0,
  coin_detail VARCHAR(255) NOT NULL DEFAULT '',
  status      ENUM('draft','open','done') NOT NULL DEFAULT 'draft',
  created_at  DATETIME NOT NULL,
  opened_at   DATETIME NULL,
  closed_at   DATETIME NULL,
  KEY ix_loot_campaign (campaign_id, status),
  CONSTRAINT fk_loot_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A stack in a haul. open until the DM gives it to someone (given, to given_to, whose name is copied into given_name)
-- or puts it in the loot box (boxed).
CREATE TABLE IF NOT EXISTS loot_items (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  loot_id    INT UNSIGNED NOT NULL,
  item_id    INT UNSIGNED NOT NULL,
  quantity   INT NOT NULL DEFAULT 1,
  notes      VARCHAR(255) NOT NULL DEFAULT '',
  status     ENUM('open','given','boxed') NOT NULL DEFAULT 'open',
  given_to   INT UNSIGNED NULL,
  given_name VARCHAR(100) NOT NULL DEFAULT '',
  decided_at DATETIME NULL,
  KEY ix_loot_items_loot (loot_id),
  CONSTRAINT fk_loot_items_loot FOREIGN KEY (loot_id) REFERENCES loot(id) ON DELETE CASCADE,
  CONSTRAINT fk_loot_items_item FOREIGN KEY (item_id) REFERENCES items(id),
  CONSTRAINT fk_loot_items_given_to FOREIGN KEY (given_to) REFERENCES characters(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What each player said about a stack in an open haul: they want it (claim), or it can go in the loot box (pass).
CREATE TABLE IF NOT EXISTS loot_claims (
  loot_item_id INT UNSIGNED NOT NULL,
  character_id INT UNSIGNED NOT NULL,
  choice       ENUM('claim','pass') NOT NULL,
  created_at   DATETIME NOT NULL,
  PRIMARY KEY (loot_item_id, character_id),
  CONSTRAINT fk_loot_claims_item FOREIGN KEY (loot_item_id) REFERENCES loot_items(id) ON DELETE CASCADE,
  CONSTRAINT fk_loot_claims_character FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- The loot box: what the party didn't want, stacked like the party stash, until the DM sells it.
CREATE TABLE IF NOT EXISTS loot_box (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campaign_id INT UNSIGNED NOT NULL,
  item_id     INT UNSIGNED NOT NULL,
  quantity    INT NOT NULL DEFAULT 1,
  notes       VARCHAR(255) NOT NULL DEFAULT '',
  KEY ix_loot_box_campaign (campaign_id),
  CONSTRAINT fk_loot_box_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
  CONSTRAINT fk_loot_box_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
