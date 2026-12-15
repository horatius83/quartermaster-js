-- Lets one player login play in several campaigns, a character in each, and lets players ask to join a campaign.
-- Only this app has these changes. The PHP app is retired: it would pick one of a login's characters at random.
-- The app runs this itself and finishes it if it was interrupted. Importing it by hand via phpMyAdmin > Import works once.
-- Each ALTER makes one change, so the app can skip exactly the ones an interrupted run already made.

SET NAMES utf8mb4;

-- A login has at most one character in each campaign, instead of one in all. user_id comes first, so this key also
-- serves fk_characters_user, which is what lets the old key go.
ALTER TABLE characters ADD UNIQUE KEY uq_characters_user_campaign (user_id, campaign_id);
ALTER TABLE characters DROP INDEX uq_characters_user;

-- What a player types to ask to join. The app makes one when the DM first opens Party & logins, and a new one when the
-- DM asks for it, which stops the old one working. Stored uppercase.
ALTER TABLE campaigns ADD COLUMN join_code VARCHAR(16) NULL AFTER purse_cp;
ALTER TABLE campaigns ADD UNIQUE KEY uq_campaigns_join_code (join_code);

-- The app checks for this table to tell whether the upgrade is done, so it comes last.
-- A player login asking to join a campaign as character_name. pending waits on the DM; accepting makes the character
-- and deletes the request. declined stays, so the player sees it, until they dismiss it or ask again.
CREATE TABLE IF NOT EXISTS join_requests (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  campaign_id    INT UNSIGNED NOT NULL,
  user_id        INT UNSIGNED NOT NULL,
  character_name VARCHAR(100) NOT NULL,
  note           VARCHAR(500) NOT NULL DEFAULT '',
  status         ENUM('pending','declined') NOT NULL DEFAULT 'pending',
  created_at     DATETIME NOT NULL,
  decided_at     DATETIME NULL,
  UNIQUE KEY uq_join_requests_user_campaign (user_id, campaign_id),
  KEY ix_join_requests_campaign (campaign_id, status),
  CONSTRAINT fk_join_requests_campaign FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
  CONSTRAINT fk_join_requests_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
