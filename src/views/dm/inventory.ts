import type { Ctx } from '../../http/context.js';
import { html, type Html } from '../../lib/html.js';
import type { StackRow } from '../../repo/inventory.js';
import type { Category, Character } from '../../repo/types.js';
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
