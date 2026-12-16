// The other players' packs, which a player sees while the DM lets the party see each other's. Only to look at: giving
// and trading still go through each player's own pack.

import { html, join, type Html } from '../../lib/html.js';
import { fmtWeight } from '../../lib/text.js';
import type { StackRow } from '../../repo/inventory.js';
import type { Character } from '../../repo/types.js';
import { categoryTag } from '../partials/common.js';

export interface PartyPack {
  char: Character;
  rows: StackRow[];
  carried: number;
}

function packSection(p: PartyPack): Html {
  const { char, rows, carried } = p;
  const id = Number(char.id);
  const over = carried > Number(char.carry_capacity);
  return html`<section aria-labelledby="party-pack-${id}" id="party-${id}">
      <header class="row-between">
        <div>
          ${char.class_label !== '' ? html`<p class="muted" style="margin:0">${char.class_label}</p>` : ''}
          <h2 class="section-title" id="party-pack-${id}" style="margin:0">${char.name}’s Pack</h2>
        </div>
        <p class="muted" style="margin:0">Carrying <strong style="color:var(--ink)">${fmtWeight(carried)}</strong> of ${fmtWeight(char.carry_capacity)}
          ${over ? html`<span class="status status-submitted" style="margin-left:6px">Encumbered</span>` : ''}</p>
      </header>
      <div class="table-wrap">
        <table class="ledger" style="min-width:560px">
          <thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Weight</th></tr></thead>
          <tbody>
            ${join(
              rows.map(
                (r) => html`<tr>
              <td><div class="item-name">${r.name}</div>${r.notes !== '' ? html`<div class="muted small">${r.notes}</div>` : ''}
                ${
                  (r.description ?? '') !== ''
                    ? html`<details class="item-desc">
                    <summary>About the ${r.name}</summary>
                    <p>${r.description}</p>
                  </details>`
                    : ''
                }
              </td>
              <td>${categoryTag(r.category, r.category_slug)}</td>
              <td>${Number(r.quantity)}</td>
              <td class="nowrap">${fmtWeight(Number(r.weight) * Number(r.quantity))}</td>
            </tr>`,
              ),
            )}
            ${rows.length ? '' : html`<tr><td colspan="4" class="empty">${char.name}’s pack is empty.</td></tr>`}
          </tbody>
        </table>
      </div>
    </section>`;
}

export function partyView(packs: PartyPack[]): Html {
  return html`<div class="player-main">
  <main class="main">
    <header>
      <h1 class="page-title">The Party’s Packs</h1>
      <p class="muted" style="margin:6px 0 0;max-width:680px">What everyone else in the party carries. To hand something over, use Give… on your own pack.</p>
    </header>
    ${
      packs.length > 1
        ? html`<nav class="pills" aria-label="Jump to a pack">
      ${join(packs.map((p) => html`<a class="pill" href="#party-${Number(p.char.id)}" hx-boost="false">${p.char.name}</a>`))}
    </nav>`
        : ''
    }
    ${packs.length ? join(packs.map(packSection)) : html`<p class="card card-dashed empty">Nobody else in the party has a login yet.</p>`}
  </main>
</div>`;
}
