import type { Ctx } from '../../http/context.js';
import { attr, html, type Html } from '../../lib/html.js';
import { coins } from '../../lib/money.js';
import { CAMPAIGN_RULESETS, campaignPacksOpen, rulesetLabel } from '../../repo/campaigns.js';
import { campaignSharesPurse } from '../../repo/purse.js';
import type { Campaign, CampaignSummary } from '../../repo/types.js';
import { rulesetOptions } from '../auth.js';

/**
 * The checkbox that lets a campaign's players see each other's packs. With htmx, ticking or clearing it saves straight
 * away and the form is drawn again, its checkbox keeping keyboard focus by its id. Without JavaScript the form has a
 * Save button instead.
 */
export function packsSwitch(ctx: Ctx, campaign: Pick<Campaign, 'id' | 'packs_open'>): Html {
  const id = Number(campaign.id);
  const url = ctx.url(`/dm/campaigns/${id}/packs`);
  return html`<form class="small" method="post" action="${url}" hx-post="${url}" hx-trigger="change" hx-target="this" hx-swap="outerHTML">
  ${ctx.csrfField()}
  <label class="check" for="packs-open-${id}"><input type="checkbox" id="packs-open-${id}" name="open" value="1"${attr('checked', campaignPacksOpen(campaign))}> Players see each other’s packs</label>
  <noscript><button class="link-btn" type="submit">Save</button></noscript>
</form>`;
}

function campaignRow(ctx: Ctx, c: CampaignSummary, current: Campaign | null, count: number): Html {
  const id = Number(c.id);
  const isCurrent = id === Number(current?.id ?? 0);
  const isEmpty = Number(c.character_count) === 0 && Number(c.store_count) === 0 && Number(c.stash_count) === 0;
  const shared = campaignSharesPurse(c);
  const characters = Number(c.character_count);
  const confirmPurse = shared
    ? `Stop sharing ${c.name}’s purse? Its ${coins(Number(c.purse_cp))} is split evenly between the party, and anything in the party stash waits there for you to hand out.`
    : `Share one purse across ${c.name}’s party? Everyone’s coin goes into it, purchases are paid from it and sales paid into it, and players can put items in a party stash.`;
  return html`<tr id="campaign-${id}">
            <td>
              <form class="move-form" method="post" action="${ctx.url(`/dm/campaigns/${id}`)}">
                ${ctx.csrfField()}
                <label class="visually-hidden" for="cname-${id}">Name of ${c.name}</label>
                <input class="input-sm" style="width:240px" id="cname-${id}" name="name" value="${c.name}" required maxlength="100">
                <button class="link-btn" type="submit">Rename</button>
                ${isCurrent ? html`<span class="status status-open">Running now</span>` : ''}
              </form>
            </td>
            <td class="nowrap">
              ${
                Number(c.ruleset_open)
                  ? html`<form class="move-form" method="post" action="${ctx.url(`/dm/campaigns/${id}/ruleset`)}" hx-confirm="Set the system of ${c.name}? This can only be done once.">
                  ${ctx.csrfField()}
                  <label class="visually-hidden" for="cruleset-${id}">System of ${c.name}</label>
                  <select class="input-sm" style="width:auto" id="cruleset-${id}" name="ruleset">
                    ${Object.entries(CAMPAIGN_RULESETS).map(([value, label]) => html`<option value="${value}"${attr('selected', c.ruleset === value)}>${label}</option>`)}
                  </select>
                  <button class="link-btn" type="submit">Set once</button>
                </form>`
                  : rulesetLabel(c.ruleset)
              }
            </td>
            <td>
              <div class="nowrap">${characters} ${characters === 1 ? 'adventurer' : 'adventurers'}</div>
              <form class="nowrap small" method="post" action="${ctx.url(`/dm/campaigns/${id}/purse`)}" style="display:flex;flex-direction:column;align-items:flex-start"
                    hx-confirm="${confirmPurse}">
                ${ctx.csrfField()}
                <input type="hidden" name="shared" value="${shared ? '0' : '1'}">
                ${
                  shared
                    ? html`<span class="muted">One shared purse</span>
                  <button class="link-btn" type="submit">Stop sharing</button>`
                    : html`<span class="muted">Purses of their own</span>
                  <button class="link-btn" type="submit">Share one purse</button>`
                }
              </form>
              ${packsSwitch(ctx, c)}
            </td>
            <td class="nowrap">${Number(c.store_count)}</td>
            <td class="nowrap muted">${c.created_at.slice(0, 10)}</td>
            <td class="right nowrap">
              ${
                isCurrent
                  ? ''
                  : html`<form method="post" action="${ctx.url('/dm/campaigns/switch')}" style="display:inline">
                  ${ctx.csrfField()}
                  <input type="hidden" name="campaign_id" value="${id}">
                  <button class="btn" type="submit">Switch to</button>
                </form>`
              }
              ${
                isEmpty && count > 1
                  ? html`<form method="post" action="${ctx.url(`/dm/campaigns/${id}/delete`)}" style="display:inline"
                      hx-confirm="Delete ${c.name}? Its pack history goes with it.">
                  ${ctx.csrfField()}
                  <button class="link-btn danger" type="submit">Delete</button>
                </form>`
                  : ''
              }
            </td>
          </tr>`;
}

export function campaignsView(ctx: Ctx, opts: { campaigns: CampaignSummary[]; current: Campaign | null }): Html {
  const { campaigns, current } = opts;
  return html`<main class="main">
  <header>
    <h1 class="page-title">Campaigns</h1>
    <p class="muted" style="margin:6px 0 0;max-width:680px">Each campaign keeps its own party, stores, carts and pack history. Only you see your campaigns. Each campaign plays one system, chosen when it starts, and only sees that system’s items, which every DM’s campaigns of that system share. The other pages show the campaign you’re running now; switch with the menu at the top of the sidebar.</p>
  </header>

  <form class="card card-dashed form-row" method="post" action="${ctx.url('/dm/campaigns')}">
    ${ctx.csrfField()}
    <label class="field grow">New campaign
      <input name="name" required maxlength="100" placeholder="e.g. Curse of the Sunken Crown">
    </label>
    <label class="field mid">System <span class="small">(can’t be changed later)</span>
      <select name="ruleset">${rulesetOptions()}</select>
    </label>
    <button class="btn btn-primary" type="submit">Start campaign</button>
  </form>

  ${
    campaigns.some((c) => Number(c.ruleset_open))
      ? html`<p class="card card-dashed" style="margin:0"><strong>Set your older campaigns’ systems.</strong> Campaigns from before systems were added all count as 5e. If one plays something else, pick it below: the items in its packs, stores, carts and history are copied into that system’s catalog, and the campaign moves to the copies. Catalog items it doesn’t use stay 5e only. Each campaign can do this once, even to confirm 5e.</p>`
      : ''
  }

  <div class="table-wrap">
    <table class="ledger">
      <caption>Your campaigns</caption>
      <thead><tr><th>Name</th><th>System</th><th>Party</th><th>Stores</th><th>Started</th><th class="right">Actions</th></tr></thead>
      <tbody>
        ${campaigns.map((c) => campaignRow(ctx, c, current, campaigns.length))}
        ${campaigns.length ? '' : html`<tr><td colspan="6" class="empty">No campaigns yet. Start one above, picking the system it plays.</td></tr>`}
      </tbody>
    </table>
  </div>
  <p class="muted small" style="margin:0">A new campaign’s system can’t be changed. A campaign can be deleted once its characters, stores and party stash are gone, so if you pick the wrong system, start another and delete the empty one.</p>
  <p class="muted small" style="margin:0">Letting players see each other’s packs adds a Party page to their top bar, listing what each of the other players carries. They can look, not change anything; their coin stays private unless the party shares a purse.</p>
  <p class="muted small" style="margin:0">A shared party purse pools everyone’s coin: carts are paid from it, sales are paid into it, and players can put items from their packs in the party stash for anyone to take. Stopping splits the purse evenly between the party.</p>
</main>`;
}
