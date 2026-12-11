// Loot: the DM's hauls (a list, and each haul's page) and the loot box. The forms are plain (boosted) forms, so each
// action redraws the page, as the player's pack does.

import type { Ctx } from '../../http/context.js';
import { attr, html, join, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { timeAgo } from '../../lib/text.js';
import type { StackRow } from '../../repo/inventory.js';
import { claimedCount, claimsOn, fairSplit, isContested, type Loot, type LootLine, type LootSummary } from '../../repo/loot.js';
import type { Category } from '../../repo/types.js';
import { categoryTag } from '../partials/common.js';
import { giveForm } from '../partials/items.js';
import type { NamedCharacter } from '../partials/pack.js';

const LOOT_LABELS: Record<string, string> = { draft: 'Not handed out', open: 'Up for claims', done: 'Handed out' };
const LOOT_STATUS_CLASS: Record<string, string> = { draft: 'pending', open: 'countered', done: 'closed' };

function lootStatus(status: string): Html {
  return html`<span class="status status-${LOOT_STATUS_CLASS[status] ?? 'closed'}">${LOOT_LABELS[status] ?? status}</span>`;
}

/** An item's name, notes and description, as the loot tables show them. */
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

/** A <select> of characters, with `selected` picked. */
function characterSelect(id: string, name: string, characters: NamedCharacter[], selected: number | null = null): Html {
  return html`<select class="input-sm" style="width:auto" id="${id}" name="${name}">
    ${join(characters.map((c) => html`<option value="${Number(c.id)}"${attr('selected', Number(c.id) === selected)}>${c.name}</option>`))}
  </select>`;
}

/** Tick boxes for who shares coin: those in `ticked`, or everyone. */
function shareChecks(prefix: string, characters: NamedCharacter[], ticked: Set<number> | null = null): Html {
  return html`${join(
    characters.map((c) => {
      const id = `${prefix}-${Number(c.id)}`;
      return html`<label class="check" for="${id}"><input type="checkbox" id="${id}" name="share[]" value="${Number(c.id)}"${attr('checked', ticked === null || ticked.has(Number(c.id)))}> ${c.name}</label>`;
    }),
  )}`;
}

// ---- The list ---------------------------------------------------------------------------------------------------------

/** The sale form as the DM filled it in: ids ticked, and what they typed. */
export interface OldSale {
  sell: Set<number>;
  price: string;
  share: Set<number>;
  one: number;
  amounts: Map<number, string>;
}

export interface LootIndexPage {
  waiting: LootSummary[];
  done: LootSummary[];
  box: StackRow[];
  characters: NamedCharacter[];
  shared: boolean;
  /** What the new-haul form, or the sale form, held when it was sent back with an error. */
  old: { name: string; coin: string; sale: OldSale | null };
}

function lootCard(ctx: Ctx, l: LootSummary): Html {
  const items = Number(l.item_count);
  return html`<a class="card card-stack loot-card" href="${ctx.url(`/dm/loot/${Number(l.id)}`)}" style="text-decoration:none;color:inherit">
    <div class="row-between" style="align-items:flex-start">
      <h3 class="card-title" style="font-size:30px;margin:0">${l.name}</h3>
      ${lootStatus(l.status)}
    </div>
    <div class="muted">${Number(l.coin_cp) > 0 ? coins(Number(l.coin_cp)) : 'No coin'} · ${items === 1 ? '1 item' : `${items} items`}${
      l.status === 'open' ? ` · ${Number(l.open_count)} still to hand out` : ''
    }</div>
    <div class="muted small">${l.status === 'draft' ? 'made ' + timeAgo(l.created_at) : 'shared out ' + timeAgo(l.opened_at)}</div>
  </a>`;
}

function boxRow(ctx: Ctx, r: StackRow, characters: NamedCharacter[], ticked: boolean): Html {
  const id = Number(r.id);
  const qty = Number(r.quantity);
  const base = ctx.url(`/dm/loot-box/${id}`);
  return html`<tr id="box-row-${id}">
    <td><label class="check"><input type="checkbox" name="sell[]" value="${id}" form="loot-sale"${attr('checked', ticked)} aria-label="Sell ${r.name}"></label></td>
    ${itemCell(r)}
    <td>${categoryTag(r.category, r.category_slug)}</td>
    <td>${qty}</td>
    <td class="nowrap">${coins(Number(r.price_cp) * qty)}</td>
    <td class="right nowrap">
      ${
        characters.length
          ? html`<details class="inline" style="display:inline-block">
        <summary>Give to…</summary>
        <form class="move-form" method="post" action="${base}/give">
          ${ctx.csrfField()}
          <label class="visually-hidden" for="box-to-${id}">Give ${r.name} to</label>
          ${characterSelect(`box-to-${id}`, 'to', characters)}
          <button class="btn" type="submit">Give</button>
        </form>
      </details>`
          : ''
      }
      <form method="post" action="${base}/delete" style="display:inline" hx-confirm="Throw away all ${qty} × ${r.name}?">
        ${ctx.csrfField()}
        <button class="link-btn danger" type="submit">Remove</button>
      </form>
    </td>
  </tr>`;
}

/** The loot box, and the form to sell from it. */
function lootBoxSection(ctx: Ctx, p: LootIndexPage): Html {
  const value = p.box.reduce((sum, r) => sum + Number(r.price_cp) * Number(r.quantity), 0);
  return html`<section class="card-stack" aria-labelledby="box-h">
    <h2 id="box-h" class="section-title">Loot box</h2>
    <p class="muted" style="margin:0;max-width:680px">What the party didn’t want. Tick what to sell, then share the proceeds out.</p>
    <div class="table-wrap">
      <table class="ledger">
        <thead><tr><th><span class="visually-hidden">Sell</span></th><th>Item</th><th>Category</th><th>Qty</th><th>Catalog value</th><th class="right">Actions</th></tr></thead>
        <tbody id="box-body">
          ${join(p.box.map((r) => boxRow(ctx, r, p.characters, p.old.sale?.sell.has(Number(r.id)) ?? false)))}
          ${p.box.length ? '' : html`<tr><td colspan="6" class="empty">The loot box is empty.</td></tr>`}
        </tbody>
      </table>
    </div>
    ${
      p.box.length
        ? html`<form id="loot-sale" class="card card-stack" method="post" action="${ctx.url('/dm/loot-box/sell')}">
      ${ctx.csrfField()}
      <h3 class="card-title" style="font-size:28px;margin:0">Sell what’s ticked</h3>
      ${
        p.shared
          ? html`<div class="form-row">
        <label class="field mid">Sale price, for all
          <input name="price" maxlength="40" placeholder="${coins(value)}" value="${p.old.sale?.price ?? ''}">
        </label>
        <button class="btn btn-primary" type="submit" name="mode" value="even">Sell into the party purse</button>
      </div>
      <p class="muted small" style="margin:0">Leave the price blank to sell at the catalog’s value. Your party shares its purse, so the proceeds go there.</p>`
          : html`<label class="field mid">Sale price, for all
        <input name="price" maxlength="40" placeholder="${coins(value)}" value="${p.old.sale?.price ?? ''}">
      </label>
      <p class="muted small" style="margin:0">Leave the price blank to sell at the catalog’s value (all of it comes to ${coins(value)}).</p>
      <fieldset class="box card-stack">
        <legend>Split it evenly</legend>
        <div class="form-row">${shareChecks('sale-share', p.characters, p.old.sale?.share ?? null)}</div>
        <div><button class="btn btn-primary" type="submit" name="mode" value="even">Sell and split evenly</button></div>
      </fieldset>
      <fieldset class="box">
        <legend>Give it all to one</legend>
        <div class="form-row">
          <label class="visually-hidden" for="sale-one">Who gets the proceeds</label>
          ${characterSelect('sale-one', 'one', p.characters, p.old.sale?.one ?? null)}
          <button class="btn btn-primary" type="submit" name="mode" value="one">Sell and give to them</button>
        </div>
      </fieldset>
      <fieldset class="box card-stack">
        <legend>Choose each share</legend>
        <div class="form-row">
          ${join(
            p.characters.map(
              (c) => html`<label class="field tiny" style="width:120px">${c.name}
            <input name="amount[${Number(c.id)}]" maxlength="40" placeholder="0 gp" value="${p.old.sale?.amounts.get(Number(c.id)) ?? ''}">
          </label>`,
            ),
          )}
        </div>
        <p class="muted small" style="margin:0">The sale is for what these add up to; the price above is left out.</p>
        <div><button class="btn btn-primary" type="submit" name="mode" value="custom">Sell and pay these shares</button></div>
      </fieldset>`
      }
    </form>`
        : ''
    }
  </section>`;
}

export function lootIndexView(ctx: Ctx, p: LootIndexPage): Html {
  return html`<main class="main">
  <header>
    <h1 class="page-title">Loot</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">Fill a haul with coin and items when the party opens a chest or wins a fight. Then give it all to one character, or share out the coin and let the party claim the items. What nobody wants goes in the loot box, to sell whenever you like.</p>
  </header>

  <form class="card form-row" method="post" action="${ctx.url('/dm/loot')}" style="padding:12px 16px">
    ${ctx.csrfField()}
    <label class="field grow">New haul
      <input name="name" maxlength="100" required placeholder="e.g. The ogre’s chest" value="${p.old.name}">
    </label>
    <label class="field mid">Coin
      <input name="coin" maxlength="40" placeholder="e.g. 120 gp 5 sp" value="${p.old.coin}">
    </label>
    <button class="btn btn-primary" type="submit">Start the haul</button>
  </form>

  <section class="card-stack" aria-labelledby="waiting-h">
    <h2 id="waiting-h" class="section-title">Still to hand out</h2>
    ${
      p.waiting.length
        ? html`<div class="grid-cards">${join(p.waiting.map((l) => lootCard(ctx, l)))}</div>`
        : html`<div class="card empty">Nothing waiting. Start a haul above.</div>`
    }
  </section>

  ${lootBoxSection(ctx, p)}

  ${
    p.done.length
      ? html`<section class="card-stack" aria-labelledby="done-h">
    <h2 id="done-h" class="section-title">Handed out lately</h2>
    <div class="grid-cards">${join(p.done.map((l) => lootCard(ctx, l)))}</div>
  </section>`
      : ''
  }
</main>`;
}

// ---- One haul ---------------------------------------------------------------------------------------------------------

export interface LootPage {
  loot: Loot;
  lines: LootLine[];
  characters: NamedCharacter[];
  /** Characters with a login, who can claim. */
  claimants: NamedCharacter[];
  shared: boolean;
  categories: Category[];
  /** What the draft's own form, or one stack's split, held when it was sent back with an error. */
  old: { name: string | null; coin: string | null; split: OldSplit | null };
}

/** A stack's split as the DM typed it. */
export interface OldSplit {
  line: number;
  give: Map<number, string>;
  box: boolean;
}

/** Who claimed a stack (and how many of it, when there's more than one), who passed, and who hasn't said. */
function claimsCell(line: LootLine, claimants: NamedCharacter[]): Html {
  const claimed = claimsOn(line);
  const many = Number(line.quantity) > 1;
  const passed = line.claims.filter((c) => c.choice === 'pass');
  const silent = claimants.filter((c) => !line.claims.some((x) => x.character_id === Number(c.id)));
  return html`<td>
    ${claimed.length ? html`<div><strong>Wanted by</strong> ${claimed.map((c) => (many ? `${c.name} (${c.quantity})` : c.name)).join(', ')}${isContested(line) ? html` <span class="status status-submitted">Contested</span>` : ''}</div>` : ''}
    ${passed.length ? html`<div class="muted small">Loot box: ${passed.map((c) => c.name).join(', ')}</div>` : ''}
    ${silent.length ? html`<div class="muted small">Waiting on ${silent.map((c) => c.name).join(', ')}</div>` : ''}
  </td>`;
}

/** Give a single item to one character: its claimant (or the first of them) picked to begin with. */
function giveOneForm(ctx: Ctx, base: string, line: LootLine, characters: NamedCharacter[]): Html {
  const id = Number(line.id);
  return html`<form class="form-row" method="post" action="${base}/give" style="gap:6px">
      ${ctx.csrfField()}
      <label class="visually-hidden" for="line-to-${id}">Give ${line.name} to</label>
      ${characterSelect(`line-to-${id}`, 'to', characters, claimsOn(line)[0]?.character_id ?? null)}
      <button class="btn btn-go" type="submit">Give</button>
    </form>`;
}

/**
 * How many of a stack each character gets, filled in with what they claimed, or with an even deal of the stack when they
 * claimed more than there is; or with what the DM typed, `old`, when that was refused.
 */
function splitForm(ctx: Ctx, base: string, line: LootLine, characters: NamedCharacter[], old: OldSplit | null): Html {
  const qty = Number(line.quantity);
  const shares = fairSplit(line);
  const filled = (id: number) => (old ? (old.give.get(id) ?? '') : shares.get(id) || '');
  return html`<form class="loot-split" method="post" action="${base}/give">
      ${ctx.csrfField()}<input type="hidden" name="line" value="${Number(line.id)}"><input type="hidden" name="of" value="${qty}">
      ${join(
        characters.map(
          (c) => html`<label>${c.name}
        <input class="input-sm" type="number" name="give[${Number(c.id)}]" min="0" max="${qty}" step="1" placeholder="0" value="${filled(Number(c.id))}" aria-label="How many ${line.name} for ${c.name}">
      </label>`,
        ),
      )}
      <label class="check"><input type="checkbox" name="box" value="1"${attr('checked', old?.box ?? false)}> Rest to loot box</label>
      <button class="btn btn-go" type="submit">Give these</button>
    </form>`;
}

function lineActions(ctx: Ctx, line: LootLine, p: LootPage): Html {
  const base = ctx.url(`/dm/loot-items/${Number(line.id)}`);
  const claimed = claimsOn(line);
  if (p.loot.status === 'draft') {
    return html`<form method="post" action="${base}/delete" style="display:inline">
      ${ctx.csrfField()}
      <button class="link-btn danger" type="submit">Remove</button>
    </form>`;
  }
  return html`<div class="actions" style="justify-content:flex-end">
    ${
      p.characters.length
        ? Number(line.quantity) > 1
          ? splitForm(ctx, base, line, p.characters, p.old.split?.line === Number(line.id) ? p.old.split : null)
          : giveOneForm(ctx, base, line, p.characters)
        : ''
    }
    ${
      isContested(line)
        ? html`<form method="post" action="${base}/roll">
      ${ctx.csrfField()}
      <button class="btn" type="submit" title="${
        Number(line.quantity) > 1 ? 'Give them what they claimed in random order, until it runs out' : `Give it to one of ${claimed.map((c) => c.name).join(', ')} at random`
      }">Roll for it</button>
    </form>`
        : ''
    }
    <form method="post" action="${base}/box">
      ${ctx.csrfField()}
      <button class="btn btn-ghost" type="submit">${Number(line.quantity) > 1 ? 'All to loot box' : 'To loot box'}</button>
    </form>
    <form method="post" action="${base}/delete" hx-confirm="Take ${Number(line.quantity) > 1 ? `all ${Number(line.quantity)} × ` : 'the '}${line.name} out of the haul? Nobody gets ${Number(line.quantity) > 1 ? 'them' : 'it'}.">
      ${ctx.csrfField()}
      <button class="link-btn danger" type="submit">Remove</button>
    </form>
  </div>`;
}

function lineRow(ctx: Ctx, line: LootLine, p: LootPage): Html {
  const qty = Number(line.quantity);
  const settled = line.status !== 'open';
  return html`<tr id="loot-line-${Number(line.id)}">
    ${itemCell(line)}
    <td>${categoryTag(line.category, line.category_slug)}</td>
    <td>${qty}</td>
    <td class="nowrap">${coins(Number(line.price_cp))}</td>
    ${
      p.loot.status === 'draft'
        ? ''
        : settled
          ? html`<td colspan="2">${
              line.status === 'given'
                ? html`<span class="status status-approved">Given</span> to ${line.given_name}`
                : html`<span class="status status-closed">Loot box</span>`
            }</td>`
          : html`${claimsCell(line, p.claimants)}`
    }
    ${settled ? '' : html`<td class="right">${lineActions(ctx, line, p)}</td>`}
  </tr>`;
}

/** Give it all to one, or share out the coin and open the items to the party. */
function handOutSection(ctx: Ctx, p: LootPage): Html {
  const base = ctx.url(`/dm/loot/${Number(p.loot.id)}`);
  const coin = Number(p.loot.coin_cp);
  if (!p.characters.length) {
    return html`<p class="notice notice-warn" style="margin:0">Add a character under <a href="${ctx.url('/dm/party')}">Party &amp; logins</a> before handing this out.</p>`;
  }
  return html`<section class="card card-stack" aria-labelledby="hand-h">
    <h2 id="hand-h" class="section-title" style="font-size:28px">Hand it out</h2>
    <form class="form-row" method="post" action="${base}/give-all">
      ${ctx.csrfField()}
      <label class="field mid">Give it all to
        ${characterSelect('all-to', 'to', p.characters)}
      </label>
      <button class="btn btn-primary" type="submit">Give everything to them</button>
    </form>
    <div class="nav-rule"></div>
    <form class="card-stack" method="post" action="${base}/share">
      ${ctx.csrfField()}
      ${
        coin <= 0
          ? ''
          : p.shared
            ? html`<p class="muted" style="margin:0">The ${coins(coin)} goes into the party purse.</p>`
            : html`<fieldset class="box">
        <legend>Split the ${coins(coin)} evenly between</legend>
        <div class="form-row">${shareChecks('share', p.characters)}</div>
      </fieldset>`
      }
      ${p.lines.length ? html`<p class="muted small" style="margin:0">Then each player can claim the items they want, and how many, or say they can go in the loot box. You hand each one out once they have.</p>` : ''}
      <div><button class="btn btn-primary" type="submit">${
        p.lines.length ? (coin > 0 ? 'Share the coin and let the party claim' : 'Let the party claim') : 'Share the coin'
      }</button></div>
    </form>
  </section>`;
}

export function lootView(ctx: Ctx, p: LootPage): Html {
  const { loot } = p;
  const base = ctx.url(`/dm/loot/${Number(loot.id)}`);
  const draft = loot.status === 'draft';
  // What the buttons below the items would give and box: contested stacks wait for the DM.
  const clear = p.lines.filter((l) => l.status === 'open' && !isContested(l));
  const claimed = clear.reduce((sum, l) => sum + claimedCount(l), 0);
  const unclaimed = clear.reduce((sum, l) => sum + Number(l.quantity) - claimedCount(l), 0);
  // Above the items while the DM fills a draft; below them once the party is claiming, for anything they missed.
  const addForm = giveForm(ctx, {
    title: draft ? 'Add an item' : 'Add an item the party missed',
    action: `${base}/add`,
    placeholder: 'e.g. Potion of Healing',
    button: 'Add to the haul',
    categories: p.categories,
    reloads: true,
  });
  return html`<main class="main">
  <p style="margin:0"><a href="${ctx.url('/dm/loot')}">← All loot</a></p>
  <header class="page-head">
    <div>
      <h1 class="page-title">${loot.name}</h1>
      <div class="muted">${lootStatus(loot.status)} ${
        draft
          ? ''
          : Number(loot.coin_cp) > 0
            ? html`· ${coins(Number(loot.coin_cp))} went to ${loot.coin_detail !== '' ? loot.coin_detail : 'nobody'}`
            : '· No coin'
      }</div>
    </div>
    ${
      draft
        ? html`<form class="card form-row" method="post" action="${base}" style="padding:12px 16px">
      ${ctx.csrfField()}
      <label class="field mid">Name <input name="name" maxlength="100" required value="${p.old.name ?? loot.name}"></label>
      <label class="field mid">Coin <input name="coin" maxlength="40" value="${p.old.coin ?? (Number(loot.coin_cp) > 0 ? coins(Number(loot.coin_cp)) : '')}" placeholder="e.g. 120 gp"></label>
      <button class="btn btn-dark" type="submit">Save</button>
    </form>`
        : ''
    }
  </header>

  ${draft ? addForm : ''}

  <section class="card-stack" aria-labelledby="items-h">
    <h2 id="items-h" class="section-title">In the haul</h2>
    <div class="table-wrap">
      <table class="ledger">
        <thead>
          <tr><th>Item</th><th>Category</th><th>Qty</th><th>Value each</th>${draft ? '' : html`<th>The party says</th>`}<th class="right">${draft ? 'Actions' : 'Hand out'}</th></tr>
        </thead>
        <tbody>
          ${join(p.lines.map((l) => lineRow(ctx, l, p)))}
          ${p.lines.length ? '' : html`<tr><td colspan="${draft ? 5 : 6}" class="empty">${draft ? 'No items yet. Add some above, or hand out just the coin.' : 'No items.'}</td></tr>`}
        </tbody>
      </table>
    </div>
    ${
      loot.status === 'open' && (claimed || unclaimed)
        ? html`<div class="actions">
      ${
        claimed
          ? html`<form method="post" action="${base}/settle">
        ${ctx.csrfField()}
        <button class="btn btn-go" type="submit">Give everyone what they claimed (${claimed})</button>
      </form>`
          : ''
      }
      ${
        unclaimed
          ? html`<form method="post" action="${base}/settle">
        ${ctx.csrfField()}<input type="hidden" name="box" value="1">
        <button class="btn btn-ghost" type="submit">${claimed ? 'Do that, and put' : 'Put'} what nobody claimed in the loot box (${unclaimed})</button>
      </form>`
          : ''
      }
    </div>`
        : ''
    }
  </section>

  ${draft ? handOutSection(ctx, p) : ''}
  ${loot.status === 'open' ? addForm : ''}

  ${
    draft
      ? html`<form method="post" action="${base}/delete" hx-confirm="Throw away ${loot.name}?">
    ${ctx.csrfField()}
    <button class="link-btn danger" type="submit">Throw this haul away</button>
  </form>`
      : ''
  }
</main>`;
}
