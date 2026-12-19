import { DbError } from '../db/index.js';
import { headerJson, type Ctx } from '../http/context.js';
import { html } from '../lib/html.js';
import { parsePrice } from '../lib/money.js';
import { charLength, clip, filterTags, parseTags } from '../lib/text.js';
import { campaignId, campaignRuleset, currentCampaign, rulesetLabel } from '../repo/campaigns.js';
import { catalogItem, catalogPage, catalogRows, deleteItem, renameOwnItem, suggestByCategory, suggestByName, type CatalogFilters } from '../repo/catalog.js';
import { allTags, categories, categoryById, createItem, itemByName, MAX_TAG_LENGTH, resetCampaignValues, setCampaignTags, setCampaignValues, setItemTags } from '../repo/items.js';
import { SRD_RULESETS, srdStatus } from '../repo/srd.js';
import { adminExists } from '../repo/users.js';
import { catalogBody, catalogRow, catalogTagFilter, catalogView } from '../views/dm/catalog.js';
import { itemDetails, suggestOptions } from '../views/partials/items.js';

/**
 * What's typed in an import line's item field (views/dm/inventory-import.ts). There's one to a line, named
 * rows[n][item], and htmx sends the field under its own name.
 */
function importRowSearch(ctx: Ctx): string {
  const rows = ctx.query.rows;
  for (const row of rows && typeof rows === 'object' ? Object.values(rows) : []) {
    const item = row && typeof row === 'object' ? (row as Record<string, unknown>).item : undefined;
    if (typeof item === 'string') return clip(item.trim(), 150);
  }
  return '';
}

/**
 * Options for the item-name suggestion list on the give and stock forms (views/partials/items.ts). Typing searches the
 * whole catalog by name, a dozen at a time; browse=1 lists one category A–Z, in batches from offset.
 */
export async function dmCatalogSuggest(ctx: Ctx): Promise<void> {
  if (ctx.getStr('browse', 1) === '1') {
    const category = await categoryById(ctx, ctx.getInt('category_id', 11));
    if (!category) {
      ctx.fragment(html``);
    }
    const offset = Math.max(0, ctx.getInt('offset', 9));
    const batch = ctx.config.suggestBrowseMax;
    const found = await suggestByCategory(ctx, Number(category.id), offset, batch + 1);
    const rows = found.slice(0, batch);
    const head = offset === 0 ? (rows.length ? `${category.name}, A–Z` : `No ${category.name} items in the catalog yet.`) : undefined;
    const more = found.length > batch ? { offset: offset + batch, category: category.name } : undefined;
    ctx.fragment(suggestOptions(rows, { head, more }));
  }
  const search = ctx.getStr('item', 150) || importRowSearch(ctx);
  ctx.fragment(suggestOptions(search === '' ? [] : await suggestByName(ctx, search)));
}

/**
 * The catalog's details of the item named in ?item=…, for the give and stock forms: its description to read, and its
 * price, weight and category, which assets/app.js copies into the form's fields.
 */
export async function dmCatalogDetails(ctx: Ctx): Promise<void> {
  const name = ctx.getStr('item', 150);
  // The id prefix of the form's item field, so the description box keeps its ids (and its label) when redrawn.
  const id = ctx.getStr('for', 40).replace(/[^a-z0-9-]/g, '') || 'item';
  ctx.fragment(itemDetails(id, name === '' ? null : await itemByName(ctx, name, await campaignRuleset(ctx)), name));
}

const PRICE_FORMAT = 'Write prices like “15 gp”, “5 sp” or “1 gp 5 sp”.';

/** The page's filters as sent along with a catalog form or row save: search, category and tags. */
function postedFilters(ctx: Ctx): CatalogFilters {
  return { search: ctx.postStr('q', 100), cat: ctx.postStr('cat', 30), tags: filterTags(ctx.body) };
}

/** The tags typed into a catalog form. A tag that's too long stops the save rather than being cut short. */
function postedTags(ctx: Ctx): string[] {
  const tags = parseTags(ctx.postStr('tags'));
  if (tags.some((tag) => charLength(tag) > MAX_TAG_LENGTH)) {
    ctx.htmxFail(`Keep each tag to ${MAX_TAG_LENGTH} characters. Separate tags with commas.`);
  }
  return tags;
}

/** Have the page's tag filter fetch itself again once this response is swapped in, because the tags in use changed. */
function refreshTagFilter(ctx: Ctx): void {
  ctx.res.set('HX-Trigger-After-Swap', headerJson({ 'qm-tags-changed': true }));
}

/** Redraw the table after a form or row save, staying on the page the DM was looking at. */
async function catalogRedraw(ctx: Ctx): Promise<never> {
  ctx.fragment(catalogBody(ctx, await catalogPage(ctx, postedFilters(ctx), ctx.postInt('page')), await categories(ctx), true));
}

export async function dmCatalog(ctx: Ctx): Promise<void> {
  const filters: CatalogFilters = { search: ctx.getStr('q'), cat: ctx.getStr('cat', 30), tags: filterTags(ctx.query) };
  if (ctx.htmxTarget === 'tag-filter') {
    ctx.fragment(catalogTagFilter(ctx, await allTags(ctx), filters.tags));
  }
  const catalog = await catalogPage(ctx, filters, ctx.getInt('page', 9));
  const cats = await categories(ctx);
  if (ctx.htmxTarget === 'catalog-body') {
    ctx.fragment(catalogBody(ctx, catalog, cats, true));
  }
  const ruleset = await campaignRuleset(ctx);
  // An older campaign whose system hasn't been set yet shows another system's catalog, so there's nothing to say.
  const srdMissing =
    !Number((await currentCampaign(ctx))?.ruleset_open) && SRD_RULESETS.includes(ruleset) && (await srdStatus(ctx, ruleset, 'gear')).present === 0
      ? { adminExists: await adminExists(ctx) }
      : null;
  const view = catalogView(ctx, {
    catalog,
    ...filters,
    inUse: await allTags(ctx),
    categories: cats,
    system: rulesetLabel(ruleset),
    srdMissing,
  });
  await ctx.page(view, 'Item catalog', 'catalog');
}

export async function dmCatalogCreate(ctx: Ctx): Promise<void> {
  const name = ctx.postStr('name', 150);
  if (name === '') {
    ctx.htmxFail('Give the item a name.');
  }
  const ruleset = await campaignRuleset(ctx);
  const taken = `“${name}” is already in this campaign’s catalog.`;
  if (await itemByName(ctx, name, ruleset)) {
    ctx.htmxFail(taken);
  }
  const priceText = ctx.postStr('price', 40);
  const price = parsePrice(priceText);
  if (priceText !== '' && price === null) {
    ctx.htmxFail(PRICE_FORMAT);
  }
  const tags = postedTags(ctx);
  try {
    await ctx.db.transaction(async () => {
      // A DM's own item is their campaign's alone.
      const item = await createItem(ctx, ruleset, name, ctx.postInt('category_id'), ctx.postFloat('weight'), price ?? 0, ctx.postText('description', 1000), await campaignId(ctx));
      await setItemTags(ctx, Number(item.id), tags);
    });
  } catch (e) {
    // Someone added the name between the check above and the insert.
    if (!(e instanceof DbError) || !(await itemByName(ctx, name, ruleset))) {
      throw e;
    }
    ctx.htmxFail(taken);
  }
  ctx.toast(`Added ${name} to the catalog.`);
  ctx.res.set('HX-Trigger-After-Swap', headerJson({ 'qm-reset': { form: '#catalog-form' }, ...(tags.length ? { 'qm-tags-changed': true } : {}) }));
  await catalogRedraw(ctx);
}

export async function dmCatalogUpdate(ctx: Ctx, id: number): Promise<void> {
  const item = (await catalogItem(ctx, id)) ?? (await ctx.abort(404, 'No such item.'));
  const campaign = await campaignId(ctx);
  // A template item's name and category are every campaign's, so only the campaign's own items can change them.
  const own = Number(item.owner_campaign_id) === campaign;
  const name = own ? ctx.postStr('name', 150) || item.name : item.name;
  const clash = own ? await itemByName(ctx, name, item.ruleset) : null;
  if (clash && Number(clash.id) !== id) {
    ctx.htmxFail(`This campaign already has an item called “${name}”.`);
  }
  const price = parsePrice(ctx.postStr('price', 40)) ?? ctx.htmxFail(PRICE_FORMAT);
  const catId = own && (await categoryById(ctx, ctx.postInt('category_id'))) ? ctx.postInt('category_id') : Number(item.category_id);
  // As stored: a textarea sends its line breaks as \r\n, which would never match the template's.
  const description = ctx.postText('description', 1000);
  // A row without the field (a tab opened before tags existed, say) leaves them alone.
  const tags = ctx.body.tags !== undefined ? postedTags(ctx) : item.tags;
  const tagsChanged = tags.join('\n') !== item.tags.join('\n');
  await ctx.db.transaction(async () => {
    if (own) await renameOwnItem(ctx, id, name, catId);
    // Price, weight and description are the campaign's own: a template item keeps the template's for everyone else.
    await setCampaignValues(ctx, campaign, item, { weight: Math.max(0, ctx.postFloat('weight')), priceCp: price, description });
    if (tagsChanged) {
      // A template item's tags are the campaign's own too, so other campaigns' shops and filters don't change.
      await setCampaignTags(ctx, campaign, item, tags);
    }
  });
  if (tagsChanged) {
    refreshTagFilter(ctx);
  }
  const row = (await catalogRows(ctx, postedFilters(ctx), id))[0];
  if (!row) {
    // The edit took it out of the filtered table, which may now be empty, so redraw the table.
    ctx.toast(`Saved ${name}. It no longer matches the filters, so it’s hidden.`);
    ctx.res.set('HX-Retarget', '#catalog-body');
    await catalogRedraw(ctx);
  }
  ctx.toast(`Saved ${name}.`);
  ctx.fragment(catalogRow(ctx, row, await categories(ctx)));
}

/** Put a template item back to the template's price, weight, description and tags, for this campaign. */
export async function dmCatalogReset(ctx: Ctx, id: number): Promise<void> {
  const item = (await catalogItem(ctx, id)) ?? (await ctx.abort(404, 'No such item.'));
  if (Number(item.owner_campaign_id) !== 0) {
    ctx.htmxFail(`${item.name} is this campaign’s own item, so there’s no catalog version to go back to.`);
  }
  const campaign = await campaignId(ctx);
  await ctx.db.transaction(() => resetCampaignValues(ctx, campaign, id));
  // Its tags may have changed back.
  refreshTagFilter(ctx);
  ctx.toast(`${item.name} is back to the catalog’s price, weight, description and tags.`);
  const row = (await catalogRows(ctx, postedFilters(ctx), id))[0];
  if (!row) {
    ctx.res.set('HX-Retarget', '#catalog-body');
    await catalogRedraw(ctx);
  }
  ctx.fragment(catalogRow(ctx, row, await categories(ctx)));
}

export async function dmCatalogDelete(ctx: Ctx, id: number): Promise<void> {
  const item = (await catalogItem(ctx, id)) ?? (await ctx.abort(404, 'No such item.'));
  if (Number(item.owner_campaign_id) !== (await campaignId(ctx))) {
    ctx.htmxFail(`${item.name} is in the ${rulesetLabel(item.ruleset)} catalog every campaign starts from, so it can’t be deleted.`);
  }
  if (Number(item.uses) > 0) {
    ctx.htmxFail(`${item.name} is in a pack, a party stash, a store, a cart, an open offer to sell, loot still to hand out or the loot box, so it can’t be deleted.`);
  }
  // Settled offers to sell, and loot lines already handed out, go with it; the pack history keeps what was sold or given.
  await ctx.db.transaction(() => deleteItem(ctx, id));
  if (item.tags.length) {
    refreshTagFilter(ctx);
  }
  ctx.toast(`Deleted ${item.name}.`);
  // The next page's first item moves up and the count changes, so the whole table is drawn again.
  await catalogRedraw(ctx);
}
