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

export interface StepperOpts {
  /** What the count is of, the same across redraws, so taps made while one is on its way carry over to the next. */
  key: string;
  /** Where the change goes, as delta, with vals alongside. */
  url: string;
  vals?: Record<string, string | number>;
  /** The element the reply replaces: the closest one around the stepper matching this. */
  target: string;
  count: number;
  /** The lowest the taps may take the count to (what's on offer to sell can't be used). */
  min?: number;
  /** "Use one Arrows", "Put back one Arrows". */
  labels: [less: string, more: string];
  small?: boolean;
}

/**
 * A count with − and + buttons. assets/app.js shows each tap straight away and sends their sum once the taps stop, so
 * quick taps aren't lost when the reply redraws the buttons, and the history gets one entry for them.
 */
export function stepper(o: StepperOpts): Html {
  const size = o.small ? raw(' style="width:32px;height:32px"') : '';
  return html`<span class="stepper" data-step-key="${o.key}" data-step-url="${o.url}" data-step-vals="${JSON.stringify(o.vals ?? {})}"
    data-step-target="${o.target}" data-step-min="${o.min ?? 0}">
    <button class="round-btn"${size} type="button" data-step="-1" aria-label="${o.labels[0]}"${o.count <= (o.min ?? 0) ? raw(' aria-disabled="true"') : ''}>−</button>
    <output data-count="${o.count}"${o.small ? raw(' style="min-width:24px;font-size:18px"') : ''}>${o.count}</output>
    <button class="round-btn"${size} type="button" data-step="1" aria-label="${o.labels[1]}">+</button>
  </span>`;
}

/** An item's category as a coloured tag; small for the cart and sale cards' lines. */
export function categoryTag(name: string, slug: string, small = false): Html {
  return html`<span class="tag ${small ? 'tag-sm ' : ''}tag-${slug}">${name}</span>`;
}
