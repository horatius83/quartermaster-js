import type { Ctx } from '../../http/context.js';
import { html, type Html } from '../../lib/html.js';
import type { StackRow } from '../../repo/inventory.js';
import type { Category } from '../../repo/types.js';
import { giveForm } from '../partials/items.js';
import { coinFields, inventoryBody, packPills, type NamedCharacter } from '../partials/pack.js';

/** The DM's editor for the party purse. */
export function partyPurseForm(ctx: Ctx, coin: number): Html {
  return html`<form id="party-purse" class="card form-row" style="padding:12px 16px"
      hx-post="${ctx.url('/dm/party-stash/purse')}" hx-target="this" hx-swap="outerHTML">
  ${coinFields(coin)}
  <button class="btn btn-dark" type="submit">Save purse</button>
</form>`;
}

export interface PartyStashPage {
  characters: NamedCharacter[];
  rows: StackRow[];
  purse: { coin_cp: number; stacks: number };
  shared: boolean;
  categories: Category[];
}

/** The party purse and stash: shown while the campaign shares a purse, or its stash still holds something. */
export function partyStashView(ctx: Ctx, p: PartyStashPage): Html {
  return html`<main class="main">
  ${packPills(ctx, { characters: p.characters, current: 0, showStash: true })}

  <header class="page-head">
    <div>
      <h1 class="page-title">Party Stash</h1>
      <a class="small" href="${ctx.url('/dm/history/party')}">See what’s changed</a>
    </div>
    ${p.shared ? partyPurseForm(ctx, p.purse.coin_cp) : ''}
  </header>

  ${
    p.shared
      ? html`<p class="muted" style="margin:0;max-width:680px">The whole party shares this purse and stash. Carts are paid from the purse and sales paid into it. Players put things from their packs in the stash, and anyone can take them out.</p>

    ${giveForm(ctx, {
      title: 'Add to the stash',
      action: ctx.url('/dm/party-stash/give'),
      placeholder: 'e.g. Bag of Holding',
      button: 'Add to stash',
      categories: p.categories,
    })}`
      : html`<p class="notice notice-warn" style="margin:0">This campaign no longer shares a purse, so players can’t see the stash. Give out what’s left, or share the purse again under <a href="${ctx.url('/dm/campaigns')}">Campaigns</a>.</p>`
  }

  <section class="card-stack" aria-labelledby="items-h">
    <h2 id="items-h" class="section-title">In the stash</h2>
    <div class="table-wrap">
      <table class="ledger">
        <thead>
          <tr><th>Item</th><th>Category</th><th>Quantity</th><th>Weight</th><th>Value each</th><th class="right">Actions</th></tr>
        </thead>
        ${inventoryBody(ctx, { rows: p.rows, others: p.characters, stash: true, filtered: false, shared: p.shared })}
      </table>
    </div>
  </section>
</main>`;
}
