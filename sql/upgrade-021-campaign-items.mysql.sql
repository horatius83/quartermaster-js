-- Lets each campaign set its own price, weight, description and tags for an item, and keeps the items a DM makes up
-- to their own campaign. The system's catalog (the SRD, and items added before this) becomes a template every campaign
-- starts from: a campaign's changes to it go in campaign_items (and campaign_item_tags), over the template's, and other
-- campaigns don't see them.
-- Only this app has these changes.
-- The app runs this itself and finishes it if it was interrupted. Importing it by hand via phpMyAdmin > Import works
-- once; a second import stops at the column that already exists.

SET NAMES utf8mb4;

-- The campaign an item belongs to, or 0 for the template every campaign of its system shares. A name is unique among a
-- system's template items and each campaign's own. The new key goes in first, so names are never left unprotected if
-- this stops partway.
ALTER TABLE items ADD COLUMN owner_campaign_id INT UNSIGNED NOT NULL DEFAULT 0 AFTER ruleset;
ALTER TABLE items ADD UNIQUE KEY uq_items_ruleset_owner_name (ruleset, owner_campaign_id, name);
ALTER TABLE items DROP INDEX uq_items_ruleset_name;
ALTER TABLE items ADD KEY ix_items_owner (owner_campaign_id);

-- A campaign's own tags for a template item, used instead of the template's while its campaign_items row has own_tags.
-- The binary collation keeps tags apart exactly as the app does, as item_tags does.
CREATE TABLE IF NOT EXISTS campaign_item_tags (
  campaign_id INT UNSIGNED NOT NULL,
  item_id     INT UNSIGNED NOT NULL,
  tag         VARCHAR(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (campaign_id, item_id, tag),
  KEY ix_campaign_item_tags_item (item_id),
  CONSTRAINT fk_campaign_item_tags_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
  CONSTRAINT fk_campaign_item_tags_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A campaign's own values for a template item. A NULL column keeps the template's: a campaign that only changed the
-- price still sees a fix to the weight. A description of '' is the campaign's way of having none. own_tags is 1 when
-- the campaign's tags (in campaign_item_tags, maybe none) replace the template's.
-- The app checks for this table to tell whether the upgrade is done, so it comes last.
CREATE TABLE IF NOT EXISTS campaign_items (
  campaign_id INT UNSIGNED NOT NULL,
  item_id     INT UNSIGNED NOT NULL,
  weight      DECIMAL(8,2) NULL,
  price_cp    INT NULL,
  description TEXT NULL,
  own_tags    TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, item_id),
  KEY ix_campaign_items_item (item_id),
  CONSTRAINT fk_campaign_items_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
  CONSTRAINT fk_campaign_items_item FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
