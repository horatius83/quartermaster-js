// The pack history table, shared by the DM's history pages and the player's.

import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { timeAgo } from '../../lib/text.js';
import type { InventoryLogRow } from '../../repo/log.js';

const LABELS: Readonly<Record<string, string>> = {
  give: 'Given by the DM',
  adjust: 'Count changed',
  remove: 'Removed',
  unpack: 'Unpacked',
  move_out: 'Handed over',
  move_in: 'Received',
  purchase: 'Bought',
  service: 'Paid for a service',
  chip_in: 'Chipped in',
  sell: 'Sold',
  coin: 'Purse changed',
  loot: 'Loot',
  loot_sale: 'Loot box sold',
};

export interface HistoryRowsOpts {
  rows: InventoryLogRow[];
  hasMore: boolean;
  /** A Character column, for the whole party's history. */
  showCharacter: boolean;
  /** Label the party's entries, in a character's history that has them. */
  markParty: boolean;
  /** The page's path, for "Show older". */
  path: string;
}

/** A page of history entries, and "Show older" when there are more, which fetches just the next page's rows. */
export function historyRows(ctx: Ctx, o: HistoryRowsOpts): Html {
  const cols = o.showCharacter ? 5 : 4;
  const older = o.hasMore ? ctx.url(`${o.path}?before=${Number(o.rows[o.rows.length - 1]!.id)}`) : '';
  return html`${join(
    o.rows.map((l) => {
      const qty = Number(l.quantity);
      const coin = Number(l.coin_cp);
      const up = qty > 0 || coin > 0;
      // A service never went into the pack, so it's a count rather than a change to it.
      const delta =
        l.action === 'service'
          ? html`<span class="delta">${Math.abs(qty)} ×</span>`
          : html`<span class="delta ${up ? 'delta-up' : 'delta-down'}">${up ? '+' : '−'}${l.item_name !== '' ? Math.abs(qty) : coins(Math.abs(coin))}</span>`;
      return html`
  <tr>
    <td class="nowrap" title="${l.created_at} UTC">${timeAgo(l.created_at)}</td>
    ${
      o.showCharacter
        ? html`<td>${
            Number(l.party ?? 0)
              ? html`<a href="${ctx.url('/dm/history/party')}">Party purse</a>`
              : l.character_id !== null
                ? html`<a href="${ctx.url(`/dm/history/${Number(l.character_id)}`)}">${l.character_name}</a>`
                : html`${l.character_name} <span class="muted small">(left the party)</span>`
          }</td>`
        : ''
    }
    <td>
      ${delta}
      ${
        l.item_name !== ''
          ? html`<span class="item-name">${l.item_name}</span>
      ${l.notes !== '' ? html`<div class="muted small">${l.notes}</div>` : ''}`
          : ''
      }
    </td>
    <td>${o.markParty && Number(l.party) ? html`<span class="status status-open">Party</span> ` : ''}${LABELS[l.action] ?? l.action}${
      l.detail !== '' ? html`<div class="muted small">${l.detail}</div>` : ''
    }</td>
    <td class="muted">${l.actor_name !== '' ? l.actor_name : '—'}</td>
  </tr>`;
    }),
  )}${
    o.hasMore
      ? html`
  <tr id="log-more">
    <td colspan="${cols}" class="empty">
      <a class="btn btn-ghost" href="${older}" hx-get="${older}" hx-target="#log-more" hx-swap="outerHTML">Show older</a>
    </td>
  </tr>`
      : ''
  }`;
}

/** The history table around historyRows(), with `emptyText` when there's nothing yet. */
export function historyTable(ctx: Ctx, o: HistoryRowsOpts & { emptyText: string }): Html {
  return html`<div class="table-wrap">
  <table class="ledger">
    <thead>
      <tr><th>When</th>${o.showCharacter ? html`<th>Character</th>` : ''}<th>Change</th><th>What happened</th><th>By</th></tr>
    </thead>
    <tbody>
      ${historyRows(ctx, o)}
      ${o.rows.length ? '' : html`<tr><td colspan="${o.showCharacter ? 5 : 4}" class="empty">${o.emptyText}</td></tr>`}
    </tbody>
  </table>
</div>`;
}
