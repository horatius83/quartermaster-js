import type { Param } from '../db/types.js';
import { currentUser } from '../auth/session.js';
import type { Ctx, TxCtx } from '../http/context.js';
import { clip, now, parseTimestamp } from '../lib/text.js';
import { campaignId } from './campaigns.js';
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
export function logInventory(ctx: TxCtx, characterId: number, action: string, entry: LogEntry = {}): Promise<void> {
  return writeInventoryLog(ctx, characterId, null, action, entry);
}

/** Record a change to a campaign's party purse or stash, as logInventory() records one to a character's pack or purse. */
export function logParty(ctx: TxCtx, campaignId: number, action: string, entry: LogEntry = {}): Promise<void> {
  return writeInventoryLog(ctx, null, campaignId, action, entry);
}

/** The entry logInventory() (given a characterId) or logParty() (given a campaignId) writes. */
async function writeInventoryLog(ctx: TxCtx, characterId: number | null, campaignId: number | null, action: string, entry: LogEntry): Promise<void> {
  const { item = null, qty = 0, coinCp = 0, notes = '', detail = '' } = entry;
  if (qty === 0 && coinCp === 0) return;
  const db = ctx.db;
  const actor = await currentUser(ctx);
  const itemId = item ? Number(item.item_id) : null;

  if (action === 'adjust') {
    const last =
      characterId !== null
        ? await db.one('SELECT * FROM inventory_log WHERE character_id = ? ORDER BY id DESC LIMIT 1' + ctx.db.forUpdate, [characterId])
        : await db.one('SELECT * FROM inventory_log WHERE campaign_id = ? AND party = 1 ORDER BY id DESC LIMIT 1' + ctx.db.forUpdate, [campaignId]);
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

/** An entry in the pack history, as inventory_log stores it. */
export interface InventoryLogRow {
  id: number;
  campaign_id: number;
  character_id: number | null;
  character_name: string;
  party: number;
  actor_user_id: number | null;
  actor_name: string;
  action: string;
  item_id: number | null;
  item_name: string;
  notes: string;
  quantity: number;
  coin_cp: number;
  detail: string;
  created_at: string;
}

/** The latest thing that happened to one item (with these notes) in a character's pack. */
export function lastPackEntry(ctx: Ctx, characterId: number, itemId: number, notes: string): Promise<InventoryLogRow | null> {
  return ctx.db.one<InventoryLogRow>('SELECT * FROM inventory_log WHERE character_id = ? AND item_id = ? AND notes = ? ORDER BY id DESC LIMIT 1', [
    characterId,
    itemId,
    notes,
  ]);
}

/**
 * Pack history, newest first, one page at a time, from before entry `beforeId` (0 = the newest). characterId null = the
 * current campaign's whole party, including characters who have since been deleted, and its party purse and stash.
 * With party, a character's history comes with the party purse and stash's, and with no characterId it's the party
 * purse and stash's alone. Returns the rows, and whether older ones exist.
 */
export async function inventoryLogPage(
  ctx: Ctx,
  characterId: number | null,
  beforeId = 0,
  party = false,
): Promise<[InventoryLogRow[], boolean]> {
  let sql = 'SELECT * FROM inventory_log WHERE campaign_id = ?';
  const params: Param[] = [await campaignId(ctx)];
  if (characterId !== null) {
    sql += party ? ' AND (character_id = ? OR party = 1)' : ' AND character_id = ?';
    params.push(characterId);
  } else if (party) {
    sql += ' AND party = 1';
  }
  if (beforeId > 0) {
    sql += ' AND id < ?';
    params.push(beforeId);
  }
  const rows = await ctx.db.all<InventoryLogRow>(`${sql} ORDER BY id DESC LIMIT ${HISTORY_PAGE_SIZE + 1}`, params);
  return [rows.slice(0, HISTORY_PAGE_SIZE), rows.length > HISTORY_PAGE_SIZE];
}
