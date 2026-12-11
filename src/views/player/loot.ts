// The player's Loot page: the hauls open to their party, where they claim items or let them go to the loot box, and
// what the loot box holds. Its forms are plain (boosted) forms, so each choice redraws the page.

import type { Ctx } from '../../http/context.js';
import { html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import type { StackRow } from '../../repo/inventory.js';
import { claimsOn, type Loot, type LootLine } from '../../repo/loot.js';
import type { Character } from '../../repo/types.js';
import { categoryTag } from '../partials/common.js';

export interface PlayerLootPage {
  char: Character;
  hauls: { loot: Loot; lines: LootLine[] }[];
  box: StackRow[];
}

function itemCell(r: StackRow): Html {
  return html`<td><div class="item-name">${r.name}</div>${r.notes !== '' ? html`<div class="muted small">${r.notes}</div>` : ''}
    ${
      (r.description ?? '') !== ''
        ? html`<details class="item-desc">
      <summary>About the ${r.name}</summary>
      <p>${r.description}</p>
    </details>`
        : ''
    }
  </td>`;
}

function choiceButton(ctx: Ctx, lineId: number, choice: string, label: string, cls: string): Html {
  return html`<form method="post" action="${ctx.url(`/loot/items/${lineId}`)}" style="display:inline">
    ${ctx.csrfField()}<input type="hidden" name="choice" value="${choice}">
    <button class="${cls}" type="submit">${label}</button>
  </form>`;
}

/** Claim a stack, choosing how many of it when there's more than one; or change how many. */
function claimForm(ctx: Ctx, line: LootLine, claimed: number): Html {
  const id = Number(line.id);
  const qty = Number(line.quantity);
  if (qty === 1) {
    return claimed ? html`` : choiceButton(ctx, id, 'claim', 'Claim it', 'btn btn-go');
  }
  return html`<form class="move-form" method="post" action="${ctx.url(`/loot/items/${id}`)}">
    ${ctx.csrfField()}<input type="hidden" name="choice" value="claim"><input type="hidden" name="of" value="${qty}">
    <label class="visually-hidden" for="claim-${id}">How many ${line.name} you want</label>
    <input class="input-sm" style="width:70px" type="number" id="claim-${id}" name="quantity" min="1" max="${qty}" step="1" required value="${claimed || 1}">
    <span class="muted">of ${qty}</span>
    <button class="btn ${claimed ? 'btn-ghost' : 'btn-go'}" type="submit">${claimed ? 'Change' : 'Claim'}</button>
  </form>`;
}

function lineRow(ctx: Ctx, char: Character, line: LootLine): Html {
  const id = Number(line.id);
  const many = Number(line.quantity) > 1;
  const said = line.claims.find((c) => c.character_id === Number(char.id)) ?? null;
  const mine = said?.choice ?? null;
  const rivals = claimsOn(line)
    .filter((c) => c.character_id !== Number(char.id))
    .map((c) => (many ? `${c.name} (${c.quantity})` : c.name));
  let status: Html;
  if (line.status === 'given') {
    status = html`<span class="status status-approved">Given</span> to ${Number(line.given_to) === Number(char.id) ? 'you' : line.given_name}`;
  } else if (line.status === 'boxed') {
    status = html`<span class="status status-closed">Loot box</span>`;
  } else {
    status = html`${
      mine === 'claim'
        ? html`<span class="status status-open">You want ${many ? said!.quantity : 'it'}</span>`
        : mine === 'pass'
          ? html`<span class="status status-closed">Loot box</span>`
          : html`<span class="status status-pending">Your call</span>`
    }
    ${rivals.length ? html`<div class="muted small">Also wanted by ${rivals.join(', ')}</div>` : ''}`;
  }
  return html`<tr id="loot-line-${id}">
    ${itemCell(line)}
    <td>${categoryTag(line.category, line.category_slug)}</td>
    <td>${Number(line.quantity)}</td>
    <td class="nowrap">${coins(Number(line.price_cp))}</td>
    <td>${status}</td>
    <td class="right nowrap">${
      line.status !== 'open'
        ? ''
        : html`${claimForm(ctx, line, said?.quantity ?? 0)}
      ${mine !== 'pass' ? choiceButton(ctx, id, 'pass', 'Loot box', 'btn btn-ghost') : ''}
      ${mine !== null ? choiceButton(ctx, id, 'none', 'Undecided', 'link-btn') : ''}`
    }</td>
  </tr>`;
}

export function playerLootView(ctx: Ctx, p: PlayerLootPage): Html {
  return html`<div class="player-main">
  <main class="main">
    <header>
      <h1 class="page-title">Loot</h1>
      <p class="muted" style="margin:6px 0 0;max-width:680px">When your DM shares out a haul, claim the items you want, as many of each as you like, and send the rest to the loot box. Your DM hands each item out, and settles it when more than one of you wants the same thing.</p>
    </header>

    ${p.hauls.length ? '' : html`<div class="card empty">No loot to claim right now.</div>`}
    ${join(
      p.hauls.map(
        ({ loot, lines }) => html`<section class="card-stack" aria-labelledby="haul-${Number(loot.id)}">
      <h2 id="haul-${Number(loot.id)}" class="section-title">${loot.name}</h2>
      ${Number(loot.coin_cp) > 0 ? html`<p class="muted" style="margin:0">Its ${coins(Number(loot.coin_cp))} went to ${loot.coin_detail !== '' ? loot.coin_detail : 'nobody'}.</p>` : ''}
      <div class="table-wrap">
        <table class="ledger" style="min-width:640px">
          <thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Value each</th><th>Status</th><th><span class="visually-hidden">Your choice</span></th></tr></thead>
          <tbody>
            ${join(lines.map((l) => lineRow(ctx, p.char, l)))}
          </tbody>
        </table>
      </div>
    </section>`,
      ),
    )}

    ${
      p.box.length
        ? html`<section class="card-stack" aria-labelledby="box-h">
      <h2 id="box-h" class="section-title">Loot box</h2>
      <p class="muted" style="margin:0">What the party didn’t want, until your DM sells it.</p>
      <div class="table-wrap">
        <table class="ledger" style="min-width:480px">
          <thead><tr><th>Item</th><th>Category</th><th>Qty</th></tr></thead>
          <tbody>
            ${join(
              p.box.map(
                (r) => html`<tr>${itemCell(r)}<td>${categoryTag(r.category, r.category_slug)}</td><td>${Number(r.quantity)}</td></tr>`,
              ),
            )}
          </tbody>
        </table>
      </div>
    </section>`
        : ''
    }
  </main>
</div>`;
}
