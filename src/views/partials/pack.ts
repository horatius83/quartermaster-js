// The pieces of a pack (or the party stash) page the DM's actions redraw: rows, filters, the sheet, the carried total.

import type { Ctx } from '../../http/context.js';
import { html, join, raw, type Html } from '../../lib/html.js';
import { coinParts, coins } from '../../lib/money.js';
import { fmtWeight } from '../../lib/text.js';
import type { StackRow } from '../../repo/inventory.js';
import type { Category, Character } from '../../repo/types.js';
import { categoryTag } from './common.js';

export interface NamedCharacter {
  id: number;
  name: string;
}

/**
 * A stack in a pack, or with stash in the party stash. characters are who it can be moved to; a pack's stack can also
 * go to the party stash while the campaign shares one (shared).
 */
export function inventoryRow(ctx: Ctx, r: StackRow, opts: { characters: NamedCharacter[]; stash?: boolean; shared: boolean }): Html {
  const { characters, stash = false, shared } = opts;
  const id = Number(r.id);
  const base = ctx.url((stash ? '/dm/stash/' : '/dm/inv/') + id);
  const toStash = !stash && shared;
  const qty = Number(r.quantity);
  const selectId = `mv-${stash ? 's' : ''}${id}`;
  // The id lets assets/app.js keep the description open when the row is drawn again (− / +, a failed move).
  return html`<tr id="${stash ? 'stash-row-' : 'inv-row-'}${id}">
  <td>
    <div class="item-name">${r.name}</div>
    ${r.notes !== '' ? html`<div class="muted small">${r.notes}</div>` : ''}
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
  <td>
    <div class="stepper">
      <button class="round-btn" type="button" aria-label="Remove one ${r.name}"
        hx-post="${base}/qty" hx-vals='{"delta": -1}' hx-target="closest tr" hx-swap="outerHTML">−</button>
      <output>${qty}</output>
      <button class="round-btn" type="button" aria-label="Add one ${r.name}"
        hx-post="${base}/qty" hx-vals='{"delta": 1}' hx-target="closest tr" hx-swap="outerHTML">+</button>
    </div>
  </td>
  <td class="nowrap">${fmtWeight(Number(r.weight) * qty)}</td>
  <td class="nowrap">${coins(Number(r.price_cp))}</td>
  <td class="right nowrap">
    ${
      characters.length || toStash
        ? html`<details class="inline" style="display:inline-block">
      <summary>${stash ? 'Give to…' : 'Move to…'}</summary>
      <form class="move-form" hx-post="${base}/move" hx-target="closest tr" hx-swap="outerHTML swap:300ms">
        <label class="visually-hidden" for="${selectId}">${stash ? 'Give' : 'Move'} ${r.name} to</label>
        <select class="input-sm" style="width:auto" id="${selectId}" name="to">
          ${toStash ? html`<option value="party">Party stash</option>` : ''}
          ${join(characters.map((c) => html`<option value="${Number(c.id)}">${c.name}</option>`))}
        </select>
        <button class="btn" type="submit">${stash ? 'Give' : 'Move'}</button>
      </form>
    </details>`
        : ''
    }
    <button class="link-btn danger" type="button"
      hx-post="${base}/delete" hx-target="closest tr" hx-swap="outerHTML swap:300ms"
      hx-confirm="Remove all ${qty} × ${r.name}?">Remove</button>
  </td>
</tr>`;
}

/**
 * A pack's rows, or with stash the party stash's. others are who a stack can move to; shared is whether the campaign
 * shares a purse, so a pack's stacks can move to the stash.
 */
export function inventoryBody(
  ctx: Ctx,
  opts: { rows: StackRow[]; others: NamedCharacter[]; filtered: boolean; stash?: boolean; shared: boolean },
): Html {
  const { rows, others, filtered, stash = false, shared } = opts;
  const empty = stash ? 'The party stash is empty.' : filtered ? 'Nothing of that kind in this pack.' : 'This pack is empty. Give them something above.';
  return html`<tbody id="inv-body">
  ${join(rows.map((r) => inventoryRow(ctx, r, { characters: others, stash, shared })))}
  ${rows.length ? '' : html`<tr><td colspan="6" class="empty">${empty}</td></tr>`}
</tbody>`;
}

/** The category chips above a pack, which redraw just its rows. */
export function inventoryFilters(ctx: Ctx, opts: { char: Pick<Character, 'id'>; cat: string; categories: Category[]; oob: boolean }): Html {
  const { char, cat, categories, oob } = opts;
  const base = ctx.url(`/dm/inventory/${Number(char.id)}`);
  const chips = [{ slug: '', name: 'All' }, ...categories].map((o) => {
    const href = o.slug === '' ? base : `${base}?cat=${encodeURIComponent(o.slug)}`;
    return html`<a class="chip" href="${href}" hx-get="${href}" hx-target="#inv-body" hx-swap="outerHTML" hx-push-url="true"${cat === o.slug ? raw(' aria-current="true"') : ''}>${o.name}</a>`;
  });
  return html`<nav id="inv-filters" class="chips" aria-label="Filter by category"${oob ? raw(' hx-swap-oob="true"') : ''}>
  ${join(chips, '\n  ')}
</nav>`;
}

/** Gold, silver and copper inputs for a purse, with what it held when drawn, so postedCoinDelta() applies only the change. */
export function coinFields(coin: number): Html {
  const p = coinParts(coin);
  return html`<input type="hidden" name="coin_was" value="${coin}">
<label class="field" style="width:84px">Gold <input name="gp" type="number" min="0" value="${p.gp}"></label>
<label class="field" style="width:70px">Silver <input name="sp" type="number" min="0" value="${p.sp}"></label>
<label class="field" style="width:70px">Copper <input name="cp" type="number" min="0" value="${p.cp}"></label>`;
}

/**
 * A character's coin, class and carrying capacity. shared is whether the campaign shares a purse, which holds the coin
 * instead. hx-disinherit keeps the form's target and swap to itself: the party purse link inside it is a boosted link,
 * which would otherwise swap the whole page it fetches into the sheet's place.
 */
export function characterSheet(ctx: Ctx, char: Character, shared: boolean): Html {
  return html`<form id="sheet" class="card form-row" style="padding:12px 16px"
      hx-post="${ctx.url(`/dm/inventory/${Number(char.id)}/sheet`)}" hx-target="this" hx-swap="outerHTML" hx-disinherit="*">
  ${
    shared
      ? html`<p class="muted small" style="margin:0;align-self:center;max-width:150px">Their coin is in the <a href="${ctx.url('/dm/party-stash')}">party purse</a>.</p>`
      : coinFields(Number(char.coin_cp))
  }
  <label class="field" style="width:150px">Class &amp; level <input name="class_label" maxlength="100" value="${char.class_label}"></label>
  <label class="field" style="width:90px">Carry (lb) <input name="carry_capacity" type="number" min="0" step="1" value="${String(Number(char.carry_capacity))}"></label>
  <button class="btn btn-dark" type="submit">Save</button>
</form>`;
}

/** "Total carried", marked Encumbered over capacity. Out-of-band unless inline, so an action on a row updates it. */
export function carriedTotal(char: Pick<Character, 'carry_capacity'>, carried: number, inline = false): Html {
  const over = carried > Number(char.carry_capacity);
  return html`<p id="carried" class="muted right" style="margin:0"${inline ? '' : raw(' hx-swap-oob="true"')}>
  Total carried: <strong style="color:var(--ink)">${fmtWeight(carried)}</strong> of ${fmtWeight(char.carry_capacity)}
  ${over ? html`<span class="status status-submitted" style="margin-left:6px">Encumbered</span>` : ''}
</p>`;
}

/**
 * The DM's pick of whose pack to open, with the party stash first when showStash (the campaign shares a purse, or its
 * stash still holds something). current is a character's id, or 0 for the stash.
 */
export function packPills(ctx: Ctx, opts: { characters: NamedCharacter[]; current: number; showStash: boolean }): Html {
  const { characters, current, showStash } = opts;
  return html`<nav class="pills" aria-label="Choose a character">
  ${showStash ? html`<a class="pill" href="${ctx.url('/dm/party-stash')}"${current === 0 ? raw(' aria-current="page"') : ''}>Party stash</a>` : ''}
  ${join(
    characters.map(
      (c) => html`<a class="pill" href="${ctx.url(`/dm/inventory/${Number(c.id)}`)}"${Number(c.id) === current ? raw(' aria-current="page"') : ''}>${c.name}</a>`,
    ),
  )}
</nav>`;
}
