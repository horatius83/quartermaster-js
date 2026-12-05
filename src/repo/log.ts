import { currentUser } from '../auth/session.js';
import type { Ctx } from '../http/context.js';
import { clip, now, parseTimestamp } from '../lib/text.js';
import type { LoggedItem } from './types.js';

export const HISTORY_PAGE_SIZE = 50;

export interface LogEntry {
  item?: LoggedItem | null;
  qty?: number;
  coinCp?: number;
  notes?: string;
  detail?: string;
}

/**
 * Record a change to a character's pack or purse. qty and coinCp are signed (negative = taken away). Repeated clicks in
 * the same direction by the same person on the same stack, within five minutes of the first, fold into one 'adjust'
 * entry. A − after a + starts a new entry, so nothing is ever erased. Call inside the transaction that makes the change.
 */
export function logInventory(ctx: Ctx, characterId: number, action: string, entry: LogEntry = {}): Promise<void> {
  return writeInventoryLog(ctx, characterId, null, action, entry);
}

/** Record a change to a campaign's party purse or stash, as logInventory() records one to a character's pack or purse. */
export function logParty(ctx: Ctx, campaignId: number, action: string, entry: LogEntry = {}): Promise<void> {
  return writeInventoryLog(ctx, null, campaignId, action, entry);
}

/** The entry logInventory() (given a characterId) or logParty() (given a campaignId) writes. */
async function writeInventoryLog(ctx: Ctx, characterId: number | null, campaignId: number | null, action: string, entry: LogEntry): Promise<void> {
  const { item = null, qty = 0, coinCp = 0, notes = '', detail = '' } = entry;
  if (qty === 0 && coinCp === 0) return;
  const db = ctx.db;
  const actor = await currentUser(ctx);
  const itemId = item ? Number(item.item_id) : null;

  if (action === 'adjust') {
    const last =
      characterId !== null
        ? await db.one('SELECT * FROM inventory_log WHERE character_id = ? ORDER BY id DESC LIMIT 1' + db.forUpdate, [characterId])
        : await db.one('SELECT * FROM inventory_log WHERE campaign_id = ? AND party = 1 ORDER BY id DESC LIMIT 1' + db.forUpdate, [campaignId]);
    if (
      last &&
      last.action === 'adjust' &&
      Number(last.item_id) === itemId &&
      last.notes === notes &&
      Number(last.actor_user_id) === Number(actor?.id ?? 0) &&
      Number(last.quantity) > 0 === qty > 0 &&
      parseTimestamp(last.created_at) > Date.now() - 300_000
    ) {
      await db.run('UPDATE inventory_log SET quantity = quantity + ? WHERE id = ?', [qty, last.id]);
      return;
    }
  }

  const values = [actor?.id ?? null, actor?.username ?? '', action, itemId, item?.name ?? '', notes, qty, coinCp, clip(detail, 255), now()];
  if (characterId !== null) {
    await db.run(
      `INSERT INTO inventory_log (campaign_id, character_id, character_name, actor_user_id, actor_name, action, item_id, item_name, notes, quantity, coin_cp, detail, created_at)
       SELECT campaign_id, id, name, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM characters WHERE id = ?`,
      [...values, characterId],
    );
  } else {
    await db.run(
      `INSERT INTO inventory_log (campaign_id, character_id, character_name, party, actor_user_id, actor_name, action, item_id, item_name, notes, quantity, coin_cp, detail, created_at)
       VALUES (?, NULL, '', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [campaignId, ...values],
    );
  }
}
