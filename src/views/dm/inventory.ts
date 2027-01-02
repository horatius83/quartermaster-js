import type { Ctx } from '../../http/context.js';
import { attr, html, join, type Html } from '../../lib/html.js';
import type { StackRow } from '../../repo/inventory.js';
import type { Category, Character, PackAccess } from '../../repo/types.js';
import { giveForm } from '../partials/items.js';
import { importForm } from './inventory-import.js';
import { carriedTotal, characterSheet, inventoryBody, inventoryFilters, packPills, type NamedCharacter } from '../partials/pack.js';

export interface InventoryPage {
  char: Character;
  characters: NamedCharacter[];
  rows: StackRow[];
  cat: string;
  categories: Category[];
  carried: number;
  shared: boolean;
  showStash: boolean;
  /** The characters whose players the DM chose to show this pack. */
  viewers: number[];
  /** The other players in the party, who this pack can be shown to. */
  players: NamedCharacter[];
  /** Whether the campaign's players see each other's packs. */
  packsOpen: boolean;
}

/** Who sees the pack while it follows the campaign's setting. */
function campaignAccess(p: InventoryPage): string {
  if (p.char.user_id === null) return `only you; ${p.packsOpen ? 'every player' : 'only their own player'} once they have a login`;
  return p.packsOpen ? 'every player' : 'only their own player';
}

/** Who sees the pack as it's set now, in a few words. */
function seenBy(p: InventoryPage): string {
  if (p.char.pack_access === 'campaign') return `As the campaign is set (now: ${campaignAccess(p)})`;
  if (p.char.pack_access === 'everyone') return 'Always every player';
  return p.players.filter((c) => p.viewers.includes(Number(c.id))).map((c) => c.name).join(', ') || 'No other player';
}

/** The DM's pick of who sees this pack on their Party page. The names only show while "Only the players I tick" is picked. */
function viewersForm(ctx: Ctx, p: InventoryPage): Html {
  const option = (value: PackAccess, label: string) => html`<label class="check"><input type="radio" name="access" value="${value}"${attr('checked', p.char.pack_access === value)}> ${label}</label>`;
  return html`<details class="card card-dashed pack-access" id="pack-access">
    <summary>Who can see this pack: <strong>${seenBy(p)}</strong></summary>
    <form class="card-stack" method="post" action="${ctx.url(`/dm/inventory/${Number(p.char.id)}/viewers`)}">
      ${ctx.csrfField()}
      <p class="muted small" style="margin:0">Players see it under Party, to look at only. Their coin stays private.</p>
      <fieldset class="box">
        <legend>Who can see ${p.char.name}’s pack</legend>
        ${option('campaign', `Follow the campaign setting (now: ${campaignAccess(p)})`)}
        ${option('everyone', 'Always every player')}
        ${option('chosen', 'Only the players I tick')}
      </fieldset>
      <fieldset class="box pack-access-players">
        <legend>Players who can see it</legend>
        ${join(p.players.map((c) => html`<label class="check"><input type="checkbox" name="viewers[]" value="${Number(c.id)}"${attr('checked', p.viewers.includes(Number(c.id)))}> ${c.name}</label>`))}
        ${p.players.length ? '' : html`<span class="muted small">No other players yet.</span>`}
      </fieldset>
      <div class="actions"><button class="btn btn-dark" type="submit">Save who can see it</button></div>
    </form>
  </details>`;
}

/** A character's pack: their sheet, the give form, and what they carry. */
export function inventoryView(ctx: Ctx, p: InventoryPage): Html {
  const id = Number(p.char.id);
  return html`<main class="main">
  ${packPills(ctx, { characters: p.characters, current: id, showStash: p.showStash })}

  <header class="page-head">
    <div>
      <h1 class="page-title">${p.char.name}’s Pack</h1>
      <a class="small" href="${ctx.url(`/dm/history/${id}`)}">See what’s changed</a>
    </div>
    ${characterSheet(ctx, p.char, p.shared)}
  </header>

  ${viewersForm(ctx, p)}

  ${giveForm(ctx, {
    title: 'Give an item',
    action: ctx.url(`/dm/inventory/${id}/give`),
    placeholder: 'e.g. Potion of Healing',
    button: 'Add to pack',
    categories: p.categories,
  })}

  ${importForm(ctx, p.char)}

  <section class="card-stack" aria-labelledby="items-h">
    <div class="row-between" style="flex-wrap:wrap">
      <h2 id="items-h" class="section-title">Carried items</h2>
      ${inventoryFilters(ctx, { char: p.char, cat: p.cat, categories: p.categories, oob: false })}
    </div>
    <div class="table-wrap">
      <table class="ledger">
        <thead>
          <tr><th>Item</th><th>Category</th><th>Quantity</th><th>Weight</th><th>Value each</th><th class="right">Actions</th></tr>
        </thead>
        ${inventoryBody(ctx, { rows: p.rows, others: p.characters.filter((c) => Number(c.id) !== id), filtered: p.cat !== '', shared: p.shared })}
      </table>
    </div>
    ${carriedTotal(p.char, p.carried, true)}
  </section>
</main>`;
}
