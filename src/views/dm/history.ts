import type { Ctx } from '../../http/context.js';
import { html, join, raw, type Html } from '../../lib/html.js';
import type { Character } from '../../repo/types.js';
import { historyTable, type HistoryRowsOpts } from '../partials/history.js';
import type { NamedCharacter } from '../partials/pack.js';

export interface DmHistoryPage extends HistoryRowsOpts {
  /** The character whose history this is, or null for the whole party's or the party purse's. */
  char: Character | null;
  /** The party purse and stash's history. */
  party: boolean;
  characters: NamedCharacter[];
  /** Offer the party purse's history: while it's shared, or its stash still holds something. */
  partyPill: boolean;
}

const current = (on: boolean) => (on ? raw(' aria-current="page"') : '');

/** The DM's pack history: the whole party's, the party purse's, or one character's. */
export function dmHistoryView(ctx: Ctx, p: DmHistoryPage): Html {
  const { char, party } = p;
  return html`<main class="main">
  <nav class="pills" aria-label="Choose a character">
    <a class="pill" href="${ctx.url('/dm/history')}"${current(!char && !party)}>Whole party</a>
    ${p.partyPill ? html`<a class="pill" href="${ctx.url('/dm/history/party')}"${current(party)}>Party purse</a>` : ''}
    ${join(
      p.characters.map(
        (c) => html`<a class="pill" href="${ctx.url(`/dm/history/${Number(c.id)}`)}"${current(char !== null && Number(c.id) === Number(char.id))}>${c.name}</a>`,
      ),
    )}
  </nav>

  <header class="page-head">
    <div>
      <h1 class="page-title">${char ? `${char.name}’s History` : party ? 'Party Purse History' : 'Pack History'}</h1>
      <p class="muted" style="margin:6px 0 0;max-width:680px">Everything that went into or out of ${
        char ? 'this pack and purse' : party ? 'the party purse and stash' : 'the party’s packs and purses'
      }, newest first.</p>
    </div>
    ${char ? html`<a class="btn" href="${ctx.url(`/dm/inventory/${Number(char.id)}`)}">Open pack</a>` : ''}
    ${party ? html`<a class="btn" href="${ctx.url('/dm/party-stash')}">Open stash</a>` : ''}
  </header>

  ${historyTable(ctx, { ...p, emptyText: 'Nothing has changed yet.' })}
</main>`;
}
