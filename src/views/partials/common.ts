import { html, raw, type Html } from '../../lib/html.js';
import { coinParts, coins, numberFormat } from '../../lib/money.js';

const POUCH_PATHS = [
  'M9 4h6l-1.5 3h-3z',
  'M10.5 7C6 9 4 13 4.5 16.5 5 19.5 8 21 12 21s7-1.5 7.5-4.5C20 13 18 9 13.5 7',
  'M10 14.5c0 1 1 1.5 2 1.5s2-.5 2-1.5-1-1.3-2-1.5-2-.6-2-1.5 1-1.5 2-1.5 2 .5 2 1.5',
];

/** Coin-pouch icon (decorative). */
export function iconPouch(): Html {
  return raw(
    '<svg aria-hidden="true" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor"' +
      ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
      POUCH_PATHS.map((d) => `<path d="${d}"/>`).join('') +
      '</svg>',
  );
}

/**
 * A count beside a nav link (carts or offers waiting on the DM, counter-offers waiting on a player), hidden at zero.
 * Rendered inline by the layout, or out-of-band after an action changes the count. `label` is for screen readers
 * ("counter-offers waiting").
 */
export function badge(opts: { id: string; count: number; inline?: boolean; label?: string }): Html {
  const { id, count, inline = false, label } = opts;
  return html`<span id="${id}" class="badge${count ? '' : ' badge-empty'}"${inline ? '' : raw(' hx-swap-oob="true"')}>${count || ''}${
    count && label ? html`<span class="visually-hidden"> ${label}</span>` : ''
  }</span>`;
}

/** The purse in the player's top bar: gp, sp and cp, marked Party while the campaign shares one. */
export function pursePill(opts: { coin: number; party?: boolean; oob?: boolean }): Html {
  const { coin, party = false, oob = false } = opts;
  const p = coinParts(coin);
  const name = party ? 'Party purse' : 'Purse';
  return html`<span id="purse" class="purse-pill" aria-label="${name}: ${coins(coin)}"${oob ? raw(' hx-swap-oob="true"') : ''}>
  ${party ? html`<span class="small">Party</span>` : ''}
  <span><strong class="gp">${numberFormat(p.gp)}</strong> gp</span>
  <span><strong>${p.sp}</strong> sp</span>
  <span><strong>${p.cp}</strong> cp</span>
</span>`;
}

/** An item's category as a coloured tag; small for the cart and sale cards' lines. */
export function categoryTag(name: string, slug: string, small = false): Html {
  return html`<span class="tag ${small ? 'tag-sm ' : ''}tag-${slug}">${name}</span>`;
}
