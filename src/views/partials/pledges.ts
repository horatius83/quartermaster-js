// Who is chipping in on a cart, as the buyer's cart, the Chip in page and the DM's review show it.

import { html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import type { CartDetail } from '../../repo/carts.js';

/**
 * What each character puts toward a cart, then what's left (as `rest`, "Left for Bryn", or null where the page already
 * shows it). `me` is the character looking, shown as You. With `warnShort` (the DM's, who sees every purse) it says who
 * no longer has what they promised. Nothing when nobody has chipped in.
 */
export function pledgeList(cart: Pick<CartDetail, 'pledges' | 'owed_cp'>, rest: string | null, me: number | null = null, warnShort = false): Html | '' {
  if (!cart.pledges.length) return '';
  return html`<ul class="list-plain pledges">
    ${join(
      cart.pledges.map(
        (p) => html`<li class="cart-line">
        <span class="name">${p.character_id === me ? 'You' : p.name}${
          p.pays_cp < p.amount_cp ? html`<br><span class="muted small">of ${coins(p.amount_cp)} promised, as the cart costs less</span>` : ''
        }${warnShort && p.pays_cp > p.coin_cp ? html`<br><span class="small" style="color:var(--clay-dark)">Only has ${coins(p.coin_cp)}</span>` : ''}</span>
        <span class="nowrap">${coins(p.pays_cp)}</span>
      </li>`,
      ),
      '\n    ',
    )}
    ${rest === null ? '' : html`<li class="cart-line"><span class="name muted">${rest}</span><span class="nowrap">${coins(cart.owed_cp)}</span></li>`}
  </ul>`;
}
