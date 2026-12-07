import { requireDm } from '../auth/guards.js';
import { DbError } from '../db/index.js';
import { headerJson, type Ctx } from '../http/context.js';
import { html } from '../lib/html.js';
import { parsePrice } from '../lib/money.js';
import { charLength, filterTags, likeContains, parseTags } from '../lib/text.js';
import { campaignRuleset, currentCampaign, rulesetLabel } from '../repo/campaigns.js';
import { catalogItem, catalogPage, catalogRows, type CatalogFilters } from '../repo/catalog.js';
import { allTags, categories, categoryById, createItem, itemByName, MAX_TAG_LENGTH, setItemTags } from '../repo/items.js';
import { SRD_RULESETS, srdStatus } from '../repo/srd.js';
import { adminExists } from '../repo/users.js';
import { catalogBody, catalogRow, catalogTagFilter, catalogView } from '../views/dm/catalog.js';
import { itemDetails, suggestOptions, type SuggestRow } from '../views/partials/items.js';

/** How many items browsing a category lists at a time, before "Show more…". */
export const SUGGEST_BROWSE_MAX = 300;

/**
 * Options for the item-name suggestion list on the give and stock forms (views/partials/items.ts). Typing searches the
 * whole catalog by name, a dozen at a time; browse=1 lists one category A–Z, in batches from offset.
 */
export async function dmCatalogSuggest(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
  const select = `SELECT i.name, i.weight, i.price_cp, i.category_id, cat.name AS category FROM items i
                    JOIN categories cat ON cat.id = i.category_id`;
  const ruleset = await campaignRuleset(ctx);
  if (ctx.getStr('browse', 1) === '1') {
    const category = await categoryById(ctx, ctx.getInt('category_id', 11));
    if (!category) {
      ctx.fragment(html``);
    }
    const offset = Math.max(0, ctx.getInt('offset', 9));
    const batch = SUGGEST_BROWSE_MAX;
    const found = await ctx.db.all<SuggestRow>(`${select} WHERE i.category_id = ? AND i.ruleset = ? ORDER BY i.name, i.id LIMIT ${batch + 1} OFFSET ${offset}`, [
      Number(category.id),
      ruleset,
    ]);
    const rows = found.slice(0, batch);
    const head = offset === 0 ? (rows.length ? `${category.name}, A–Z` : `No ${category.name} items in the catalog yet.`) : undefined;
    const more = found.length > batch ? { offset: offset + batch, category: category.name } : undefined;
    ctx.fragment(suggestOptions(rows, { head, more }));
  }
  const search = ctx.getStr('item', 150);
  const rows =
    search === '' ? [] : await ctx.db.all<SuggestRow>(`${select} WHERE i.name LIKE ? ESCAPE '!' AND i.ruleset = ? ORDER BY i.name LIMIT 12`, [likeContains(search), ruleset]);
  ctx.fragment(suggestOptions(rows));
}

/**
 * The catalog's details of the item named in ?item=…, for the give and stock forms: its description to read, and its
 * price, weight and category, which assets/app.js copies into the form's fields.
 */
export async function dmCatalogDetails(ctx: Ctx): Promise<void> {
  await requireDm(ctx);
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
  await requireDm(ctx);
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
  await requireDm(ctx);
  const name = ctx.postStr('name', 150);
  if (name === '') {
    ctx.htmxFail('Give the item a name.');
  }
  const ruleset = await campaignRuleset(ctx);
  const taken = `“${name}” is already in the catalog for ${rulesetLabel(ruleset)}.`;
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
      const item = await createItem(ctx, ruleset, name, ctx.postInt('category_id'), ctx.postFloat('weight'), price ?? 0, ctx.postStr('description', 1000));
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
  await requireDm(ctx);
  const item = (await catalogItem(ctx, id)) ?? (await ctx.abort(404, 'No such item.'));
  const name = ctx.postStr('name', 150) || item.name;
  const clash = await itemByName(ctx, name, item.ruleset);
  if (clash && Number(clash.id) !== id) {
    ctx.htmxFail(`Another ${rulesetLabel(item.ruleset)} item is already called “${name}”.`);
  }
  const price = parsePrice(ctx.postStr('price', 40)) ?? ctx.htmxFail(PRICE_FORMAT);
  const catId = (await categoryById(ctx, ctx.postInt('category_id'))) ? ctx.postInt('category_id') : Number(item.category_id);
  const description = ctx.postStr('description', 1000);
  // A row without the field (a tab opened before tags existed, say) leaves them alone.
  const tags = ctx.body.tags !== undefined ? postedTags(ctx) : item.tags;
  const tagsChanged = tags.join('\n') !== item.tags.join('\n');
  await ctx.db.transaction(async () => {
    await ctx.db.run('UPDATE items SET name = ?, category_id = ?, weight = ?, price_cp = ?, description = ? WHERE id = ?', [
      name,
      catId,
      Math.max(0, ctx.postFloat('weight')),
      price,
      description === '' ? null : description,
      id,
    ]);
    if (tagsChanged) {
      await setItemTags(ctx, id, tags);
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

export async function dmCatalogDelete(ctx: Ctx, id: number): Promise<void> {
  await requireDm(ctx);
  const item = (await catalogItem(ctx, id)) ?? (await ctx.abort(404, 'No such item.'));
  if (Number(item.uses) > 0) {
    ctx.htmxFail(`${item.name} is in a pack, a party stash, a store, a cart, an open offer to sell, loot still to hand out or the loot box, so it can’t be deleted.`);
  }
  // Settled offers to sell, and loot lines already handed out, go with it; the pack history keeps what was sold or given.
  await ctx.db.transaction(async () => {
    await ctx.db.run('DELETE FROM sales WHERE item_id = ?', [id]);
    await ctx.db.run("DELETE FROM loot_items WHERE item_id = ? AND status <> 'open'", [id]);
    await ctx.db.run('DELETE FROM items WHERE id = ?', [id]);
  });
  if (item.tags.length) {
    refreshTagFilter(ctx);
  }
  ctx.toast(`Deleted ${item.name}.`);
  // The next page's first item moves up and the count changes, so the whole table is drawn again.
  await catalogRedraw(ctx);
}
