import type { Ctx } from '../../http/context.js';
import { html, type Html } from '../../lib/html.js';
import type { Character } from '../../repo/types.js';
import { historyTable, type HistoryRowsOpts } from '../partials/history.js';

/** A player's own pack history, with the party purse and stash's while their campaign shares one (party). */
export function playerHistoryView(ctx: Ctx, p: HistoryRowsOpts & { char: Character; party: boolean }): Html {
  return html`<div class="player-main">
  <main class="main">
    <header class="page-head">
      <div>
        <p class="muted" style="margin:0">${p.char.class_label}</p>
        <h1 class="page-title">${p.char.name}’s History</h1>
      </div>
      <a class="btn" href="${ctx.url('/pack')}">Back to my pack</a>
    </header>
    <p class="muted" style="margin:0;max-width:680px">Everything that went into or out of your pack and purse${p.party ? ', and the party purse and stash' : ''}, newest first.</p>

    ${historyTable(ctx, { ...p, showCharacter: false, emptyText: 'Nothing has changed in your pack yet.' })}
  </main>
</div>`;
}
