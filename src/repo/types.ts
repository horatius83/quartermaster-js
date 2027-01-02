// Rows as the queries return them. Columns are the schema's; numbers come back as numbers from both drivers.

export type Role = 'admin' | 'dm' | 'player';

export interface User {
  id: number;
  username: string;
  role: Role;
  session_version: number;
}

export interface UserWithHash extends User {
  password_hash: string;
  created_at: string;
}

export interface Campaign {
  id: number;
  owner_user_id: number | null;
  name: string;
  ruleset: string;
  ruleset_open: number;
  shared_purse: number;
  purse_cp: number;
  /** What players type to ask to join; null until the DM first opens Party & logins. */
  join_code: string | null;
  /** 1 while the players can see each other's packs on their Party page, but for characters with a pack_access of their own. */
  packs_open: number;
  created_at: string;
}

export interface CampaignSummary extends Campaign {
  character_count: number;
  store_count: number;
  stash_count: number;
}

/**
 * Who sees a character's pack besides its own player and the DM: 'campaign' follows the campaign's packs_open (which
 * leaves out characters with no login), 'everyone' is every player, 'chosen' only the players in pack_viewers.
 */
export type PackAccess = 'campaign' | 'everyone' | 'chosen';

export interface Character {
  id: number;
  campaign_id: number;
  user_id: number | null;
  name: string;
  class_label: string;
  coin_cp: number;
  carry_capacity: number;
  pack_access: PackAccess;
  created_at: string;
}

export interface Category {
  id: number;
  name: string;
  slug: string;
}

export interface Item {
  id: number;
  ruleset: string;
  /** The campaign whose own item this is, or 0 for the template its system's campaigns share. */
  owner_campaign_id: number;
  name: string;
  category_id: number;
  weight: number;
  price_cp: number;
  description: string | null;
}

/** An item reference as the history log takes it: its id under item_id, and its name. */
export interface LoggedItem {
  item_id: number;
  name: string;
}
