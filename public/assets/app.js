// Small helpers that sit alongside htmx. Loaded as an ES module (deferred, strict, its own scope), after htmx's
// classic script, which provides the global `htmx`.
/* global htmx */

const TOAST_MS = 4500;

const container = () => document.getElementById('toasts');

function dismissLater(el) {
  setTimeout(() => {
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 400);
  }, TOAST_MS);
}

function showToast(message, kind) {
  const box = container();
  if (!box) return;
  const p = document.createElement('p');
  p.className = `toast toast-${kind || 'ok'}`;
  p.textContent = message;
  box.appendChild(p);
  dismissLater(p);
}

// Server sends HX-Trigger: {"qm-toast": {"items": [{message, kind}]}}
document.addEventListener('qm-toast', (evt) => {
  for (const t of evt.detail?.items ?? []) showToast(t.message, t.kind);
});

// Server sends HX-Trigger: {"qm-reset": {"form": "#give-form"}}
document.addEventListener('qm-reset', (evt) => {
  const sel = evt.detail?.form;
  const form = sel && document.querySelector(sel);
  if (form) {
    form.reset();
    forgetMatch(form);
    form.querySelector('input:not([type=hidden])')?.focus();
  }
});

// Every request passes through here before it's sent, because some have to wait. htmx only fires htmx:confirm for an
// element with hx-confirm, so each request is given something to confirm, and the question an element does have is
// asked here.
//
// A catalog redraw waits for row saves in flight. If it overtook one, the table would show the row's old values, and
// the next edit to that row would save them over the new ones. (See catalogView in src/views/dm/catalog.ts.)
//
// A store's shelf row saves one change at a time (stockRowView in src/views/dm/stores.ts). Each save redraws the row, so
// with two at once the first reply would replace the row the second was to update, and the DM wouldn't see that change.
// One click can make two: typing a price and clicking "On sale" saves both. The later ones wait in shelfSaves, by row,
// and are made again on the redrawn row.
let rowSaves = 0;
const afterRowSaves = [];
const shelfSaves = new Map();
document.addEventListener('htmx:config:request', (evt) => {
  const { ctx } = evt.detail;
  const elt = ctx.sourceElement;
  const waiting = shelfSaves.get(elt.closest('#stock-body tr'));
  if (waiting) {
    evt.preventDefault();
    // Once per control: what it holds when its turn comes is what gets saved.
    if (!waiting.some((w) => w.elt === elt)) waiting.push({ elt, type: ctx.sourceEvent.type });
    return;
  }
  ctx.qmQuestion = ctx.confirm;
  ctx.confirm ||= 'wait';
});
// oxlint-disable-next-line typescript/no-misused-promises -- htmx is told what to do by issueRequest and dropRequest, not the return value.
document.addEventListener('htmx:confirm', async (evt) => {
  evt.preventDefault();
  const { ctx, issueRequest, dropRequest } = evt.detail;
  const elt = ctx.sourceElement;
  // Queued behind a request whose reply replaced the element it came from, so there'd be nowhere to show its own.
  if (!elt.isConnected) return dropRequest();
  // Marked before anything is waited for, so a second change made by the same click sees it. (Unmarked below, when
  // htmx is done with the request, sent or not.)
  const shelfRow = elt.closest('#stock-body tr');
  if (shelfRow) {
    shelfSaves.set(shelfRow, []);
    ctx.qmShelfRow = shelfRow;
  }
  if (ctx.qmQuestion && !window.confirm(ctx.qmQuestion)) return dropRequest();
  // Taps on the − / + steppers (below) go before anything else the page asks for.
  if (!elt.closest('.stepper[data-step-key]') && stepsWaiting()) await sendAllSteps();
  if (ctx.target?.id === 'catalog-body' && rowSaves > 0) {
    while (rowSaves > 0) await new Promise((resolve) => afterRowSaves.push(resolve));
    if (!elt.isConnected) {
      // The save replaced the row this request came from: ask again from its replacement.
      dropRequest();
      if (elt.id) document.getElementById(elt.id)?.click();
      return;
    }
  }
  if (!elt.isConnected) return dropRequest();
  if (elt.closest('#catalog-body')) {
    rowSaves++;
    ctx.qmRowSave = true;
  }
  issueRequest();
});
// The reply, if there was one, is swapped in and wired up by now.
document.addEventListener('htmx:finally:request', (evt) => {
  const { ctx } = evt.detail;
  if (ctx.qmRowSave && --rowSaves === 0) {
    for (const resolve of afterRowSaves.splice(0)) resolve();
  }
  // Once htmx has also taken the request off its element's queue, which it does straight after this event.
  if (ctx.qmShelfRow) queueMicrotask(() => nextShelfSaves(ctx.qmShelfRow));
});
function nextShelfSaves(row) {
  const waiting = shelfSaves.get(row);
  shelfSaves.delete(row);
  const again = [];
  for (const { elt, type } of waiting) {
    // A save that was refused leaves the row as it is. Otherwise the control has a replacement, unless the save took it
    // away.
    const now = elt.isConnected ? elt : document.getElementById(elt.id);
    if (!now) continue;
    if (now !== elt) {
      if (elt.type === 'checkbox') now.checked = elt.checked;
      else if (elt.matches('input')) now.value = elt.value;
    }
    again.push([now, type]);
  }
  // The first of these saves now, and the rest wait for it in turn.
  for (const [elt, type] of again) htmx.trigger(elt, type);
}

// htmx finds a request's target when it's asked for, and drops the reply if that element has been replaced since: by the
// reply a search waited its turn behind, or by another button's (two quick "Add to cart"s both redraw the cart). Give it
// the element's replacement instead.
document.addEventListener('htmx:after:request', (evt) => {
  const { ctx } = evt.detail;
  if (ctx.target?.isConnected === false && ctx.target.id) ctx.target = document.getElementById(ctx.target.id) ?? ctx.target;
});

// Which replies get swapped in, decided before the other htmx:before:swap listeners below see them.
// An error page never is (htmx would put it in the target); the toast at the end of this file says what happened. Back
// and Forward are the exception: the address has already changed, so the page there is shown whatever it is.
//
// A boosted link only swaps the page body, so after a deploy a tab left open would keep running the old app.js and
// app.css against new markup. When the page fetched says its assets have changed, load it in full instead.
// Only pages fetched by GET: a form's reply was built from messages and kept input taken from the session, so fetching
// it again would lose them. Forms here answer with a redirect, which htmx follows as a full page load (HX-Redirect),
// so they pick up new assets anyway. Back and Forward, which fetch the page again, do the same, and also load in full
// when they were redirected (signed out since, say), so the address matches the page.
const restoringHistory = (ctx) => ctx.request.headers['HX-History-Restore-Request'] === 'true';
function assetsChanged(html) {
  const mine = document.querySelector('meta[name="qm-assets"]');
  const theirs = /<meta name="qm-assets" content="([^"]*)"/.exec(html || '');
  return !!(mine && theirs && theirs[1] !== mine.getAttribute('content'));
}
document.addEventListener('htmx:before:swap', (evt) => {
  const { ctx } = evt.detail;
  const { raw, status } = ctx.response;
  const skip = () => {
    evt.preventDefault();
    evt.stopImmediatePropagation();
  };
  if (restoringHistory(ctx)) {
    if (!raw.redirected && !assetsChanged(ctx.text)) return;
    skip();
    window.location.reload();
  } else if (status >= 400) {
    skip();
  } else if (ctx.request.headers['HX-Boosted'] && ctx.request.method === 'GET' && assetsChanged(ctx.text)) {
    skip();
    window.location.href = raw.url;
  }
});

// Item-name suggestions (itemSuggest in src/views/partials/items.ts). Typing searches the catalog through htmx; the
// ▾ button lists the category chosen in the form's Category field. This opens, closes and picks. The stock form's
// Notes field (src/views/dm/stores.ts) suggests spells the same way, with no ▾ button.
// The list's state lives on it: data-mode is "search" or "browse"; data-settled is text the user is done with (an
// item picked, or the list dismissed), which no search reply may reopen the list over; and data-gen counts the user's
// moves, so any reply that arrives after one of them is dropped. Browse requests go through htmx too (so a sign-in
// redirect or a server error is handled like any other), marked with an X-QM-Suggest header.
function suggestParts(el) {
  const box = el?.closest?.('.suggest');
  if (!box) return null;
  const input = box.querySelector('[role="combobox"]');
  const list = box.querySelector('.suggest-list');
  return input && list ? { box, input, list, toggle: box.querySelector('.suggest-toggle') } : null;
}
const suggestOptions = (p) => p.list.querySelectorAll('[role="option"]');
// The Category field that goes with an item field: the form's, or on the import page (a field to a line) the line's.
const suggestCategory = (p) =>
  (p.box.closest('.suggest-scope') ?? p.box.closest('form'))?.querySelector('select[name="category_id"], select[data-suggest-category]') ?? null;

function setSuggestActive(p, index) {
  const opts = suggestOptions(p);
  opts.forEach((o, i) => o.setAttribute('aria-selected', i === index ? 'true' : 'false'));
  p.list.dataset.active = String(index);
  const opt = opts[index];
  if (opt) {
    p.input.setAttribute('aria-activedescendant', opt.id);
    // Scroll the list only. scrollIntoView would also scroll the page and could push the input off screen.
    if (opt.offsetTop < p.list.scrollTop) p.list.scrollTop = opt.offsetTop;
    else if (opt.offsetTop + opt.offsetHeight > p.list.scrollTop + p.list.clientHeight) {
      p.list.scrollTop = opt.offsetTop + opt.offsetHeight - p.list.clientHeight;
    }
  } else {
    p.input.removeAttribute('aria-activedescendant');
  }
}
function setSuggestOpen(p, open) {
  p.list.hidden = !open;
  p.input.setAttribute('aria-expanded', open ? 'true' : 'false');
  p.toggle?.setAttribute('aria-expanded', open && p.list.dataset.mode === 'browse' ? 'true' : 'false');
  if (!open) setSuggestActive(p, -1);
}
function numberSuggestions(p) {
  suggestOptions(p).forEach((o, i) => {
    o.id = `${p.list.id}-${i}`;
  });
}
function suggestMoved(p) {
  p.list.dataset.gen = String((parseInt(p.list.dataset.gen || '0', 10) || 0) + 1);
}
function closeSuggestions(p) {
  suggestMoved(p);
  setSuggestOpen(p, false);
}
// Closed on purpose (Escape, ▾ again, or a pick), unlike a tap elsewhere: changing Category doesn't bring it back, and
// nor does a search for this text that was still waiting out its typing delay.
function dismissSuggestions(p) {
  p.list.dataset.mode = '';
  p.list.dataset.settled = p.input.value;
  closeSuggestions(p);
}
// A suggestion field whose search takes in another field (hx-include="#that-field": the stock form's Notes takes in
// the item, whose spell level picks the spells). When that field changes, the list held is for its old value, so drop
// it (and any reply still on its way) and, if there's text to search for, search again.
function refreshDependents(field) {
  if (!field.id) return;
  for (const input of document.querySelectorAll(`[role="combobox"][hx-include="#${field.id}"]`)) {
    const p = suggestParts(input);
    if (!p) continue;
    p.list.innerHTML = '';
    p.list.dataset.mode = '';
    delete p.list.dataset.settled;
    closeSuggestions(p);
    if (input.value !== '') htmx.trigger(input, 'qm-refresh');
  }
}
function pickSuggestion(p, opt) {
  if (opt.dataset.more) {
    // "Show more" at the end of a long category: load the next batch under this one.
    requestBrowse(p, 'more', opt.dataset.more);
    return;
  }
  p.input.value = opt.dataset.value;
  refreshDependents(p.input);
  // A catalog item keeps its own category, so show that one rather than leave a different one chosen.
  const category = suggestCategory(p);
  const id = opt.dataset.categoryId;
  const details = itemDetailsFor(p.input);
  if (category && id && category.value !== id && category.querySelector(`option[value="${id}"]`)) {
    category.value = id;
    // Filled in by the pick, not chosen by the DM, so the description box (below) treats it as such.
    if (details) category.dataset.autofilled = id;
  }
  // A pick fills Price, Weight and Category from the catalog, over whatever they hold (see the description box,
  // below), except where the DM's own value already matches, which stays theirs. The pick also cancels a request the
  // typing had waiting (a new trigger replaces the one an element has waiting), so nothing replaces this one.
  if (details) htmx.trigger(p.input, 'qm-item-changed', { pick: true });
  noteImportChoice(p.input, opt.dataset.value);
  dismissSuggestions(p);
}
function requestBrowse(p, kind, offset) {
  const category = suggestCategory(p);
  const url =
    `${p.input.getAttribute('hx-get')}?browse=1&category_id=${encodeURIComponent(category ? category.value : '')}` +
    (offset ? `&offset=${encodeURIComponent(offset)}` : '');
  // Sent from ▾, not the field: requests from the field share its hx-sync, so a search still in its typing delay
  // would fire and abort this one.
  htmx.ajax('GET', url, {
    source: p.toggle,
    target: p.list,
    swap: kind === 'more' ? 'beforeend' : 'innerHTML',
    headers: { 'X-QM-Suggest': kind },
  });
}
function browseSuggestions(p) {
  suggestMoved(p);
  p.list.dataset.mode = 'browse';
  requestBrowse(p, 'browse');
}

// Which request a reply answers: a typed search, a browse (▾), or "more" of a browse.
const suggestKind = (ctx) => ctx.request.headers['X-QM-Suggest'] || 'search';

// Note how far along the user was when each request (search or browse) was sent, so a late reply can be dropped.
document.addEventListener('htmx:before:request', (evt) => {
  const { ctx } = evt.detail;
  const p = suggestParts(ctx.sourceElement);
  if (!p || (ctx.sourceElement !== p.input && ctx.sourceElement !== p.toggle)) return;
  ctx.qmGen = p.list.dataset.gen;
});
document.addEventListener('htmx:before:swap', (evt) => {
  const { ctx } = evt.detail;
  const p = suggestParts(ctx.target);
  if (!p || ctx.target !== p.list || ctx.swap === 'none') return;
  const kind = suggestKind(ctx);
  // Any reply is stale once the user has typed, browsed, picked or closed the list since asking: each of those moves
  // data-gen on. (hx-sync only aborts a request once the next is sent, so replies do land late.) A search can also be
  // sent after one of those, when its typing delay runs out: it mustn't replace a list being browsed (▾ tapped
  // straight after typing), or reopen the list over a pick or Escape.
  const stale =
    ctx.qmGen !== p.list.dataset.gen ||
    (kind === 'search' && (p.list.dataset.mode === 'browse' || p.input.value === p.list.dataset.settled));
  if (stale) {
    evt.preventDefault();
  } else if (kind === 'more') {
    const more = p.list.querySelector('[data-more]');
    ctx.qmFirstNew = suggestOptions(p).length - (more ? 1 : 0);
    more?.remove();
  }
});
document.addEventListener('htmx:after:swap', (evt) => {
  const { ctx } = evt.detail;
  const p = suggestParts(ctx.target);
  if (!p || ctx.target !== p.list || ctx.swap === 'none') return;
  const kind = suggestKind(ctx);
  numberSuggestions(p);
  if (kind === 'search') {
    p.list.scrollTop = 0;
    // Don't pop open if the user has already moved on (e.g. tapped another field before the reply came).
    setSuggestOpen(p, suggestOptions(p).length > 0 && p.input.value !== '' && document.activeElement === p.input);
  } else if (kind === 'browse') {
    p.list.scrollTop = 0;
    setSuggestOpen(p, true);
  } else if (parseInt(p.list.dataset.active || '-1', 10) >= 0) {
    // Chosen from the keyboard: carry on from the first of the new items.
    setSuggestActive(p, ctx.qmFirstNew);
  }
});

document.addEventListener('input', (evt) => {
  refreshDependents(evt.target);
  // What was filled in was for the old name. Take it out now rather than when the description box catches up, so
  // Enter or Add to shelf straight after typing can't stock the new name at the old one's price.
  if (itemDetailsFor(evt.target)) forgetFilledIn(evt.target.form);
  const p = suggestParts(evt.target);
  if (!p || evt.target !== p.input) return;
  // Typing always searches the whole catalog, even with a category being browsed.
  suggestMoved(p);
  p.list.dataset.mode = 'search';
  delete p.list.dataset.settled;
  if (p.input.value === '') {
    p.list.innerHTML = '';
    setSuggestOpen(p, false);
  }
});

document.addEventListener('keydown', (evt) => {
  const p = suggestParts(evt.target);
  if (!p) return;
  if (evt.target === p.toggle) {
    // Enter or Space activates ▾ (see the click handler), which then moves focus into the field. The mark lasts only
    // until the key comes up, so it can't make a later tap or a screen reader's double-tap look like a key.
    if (evt.key === 'Enter' || evt.key === ' ') p.toggle.dataset.keyboard = '1';
    if (evt.key === 'Escape' && !p.list.hidden) {
      evt.preventDefault();
      dismissSuggestions(p);
      return;
    }
    // Down with the list closed opens it, like Enter; with it open, the arrow keys carry on in the field.
    if (evt.key === 'ArrowDown' && p.list.hidden) {
      evt.preventDefault();
      browseSuggestions(p);
      p.input.focus();
      return;
    }
    if ((evt.key === 'ArrowDown' || evt.key === 'ArrowUp') && !p.list.hidden) p.input.focus();
    else return;
  } else if (evt.target !== p.input) {
    return;
  }
  const count = suggestOptions(p).length;
  const active = parseInt(p.list.dataset.active || '-1', 10);
  if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
    // Down on an empty field with the list closed browses, like the ▾ button. (Whatever the closed list still holds
    // may be another category's.)
    if (evt.key === 'ArrowDown' && p.list.hidden && p.input.value === '' && p.toggle) {
      evt.preventDefault();
      browseSuggestions(p);
      return;
    }
    if (!count) return;
    evt.preventDefault();
    if (p.list.hidden) setSuggestOpen(p, true);
    // Cycle through the options and back to the typed text (-1).
    let next = active + (evt.key === 'ArrowDown' ? 1 : -1);
    if (next >= count) next = -1;
    if (next < -1) next = count - 1;
    setSuggestActive(p, next);
  } else if (evt.key === 'Enter' && !p.list.hidden && active >= 0) {
    evt.preventDefault();
    pickSuggestion(p, suggestOptions(p)[active]);
  } else if (evt.key === 'Escape' && !p.list.hidden) {
    evt.preventDefault();
    dismissSuggestions(p);
  }
});
// Space clicks on keyup, after this; Enter clicked on keydown, before it. Either way the click has had the mark.
function forgetKeyboard(evt) {
  const toggle = evt.target.closest?.('.suggest-toggle');
  if (toggle) setTimeout(() => delete toggle.dataset.keyboard, 0);
}
document.addEventListener('keyup', forgetKeyboard);
document.addEventListener('focusout', forgetKeyboard);

// Keep focus where it is while tapping or clicking the list or the ▾ button. If the input has focus it keeps it (and
// a phone keeps its keyboard); if it hasn't, browsing doesn't pop the keyboard up.
document.addEventListener('mousedown', (evt) => {
  if (evt.target.closest?.('.suggest-list, .suggest-toggle')) evt.preventDefault();
});
document.addEventListener('click', (evt) => {
  if (!evt.target.closest) return;
  const toggle = evt.target.closest('.suggest-toggle');
  const fromToggle = suggestParts(toggle);
  if (fromToggle) {
    const p = fromToggle;
    const fromKeyboard = toggle.dataset.keyboard;
    delete toggle.dataset.keyboard;
    if (!p.list.hidden && p.list.dataset.mode === 'browse') {
      dismissSuggestions(p);
    } else {
      browseSuggestions(p);
      // From the keyboard (Enter or Space on ▾), carry on in the field, where the arrow keys move through the list.
      // Not for taps: a phone would put its keyboard up over the list. (A click's detail is 0 for a screen reader's
      // double-tap as well as for keys, so the keydown handler marks keyboard use instead.)
      if (fromKeyboard) p.input.focus();
    }
    return;
  }
  const opt = evt.target.closest('.suggest-list [role="option"]');
  const p = suggestParts(opt);
  if (p) pickSuggestion(p, opt);
});
// Close when the user moves on: a tap or click elsewhere, or tabbing out of the field and its button.
document.addEventListener('pointerdown', (evt) => {
  // A tap or click on ▾ isn't keyboard use, whatever keys were pressed on it before.
  const toggle = evt.target.closest?.('.suggest-toggle');
  if (toggle) delete toggle.dataset.keyboard;
  for (const box of document.querySelectorAll('.suggest')) {
    const p = suggestParts(box);
    if (p && !p.list.hidden && !box.contains(evt.target)) closeSuggestions(p);
  }
});
document.addEventListener('focusout', (evt) => {
  const p = suggestParts(evt.target);
  if (p && !p.list.hidden && evt.relatedTarget && !p.box.contains(evt.relatedTarget)) closeSuggestions(p);
});
// Changing Category while browsing shows the new category. The list closes when the select is tapped (and on a phone
// it covers the select), so this counts a list closed by a tap elsewhere, but not one dismissed with ▾ or Escape.
document.addEventListener('change', (evt) => {
  if (!evt.target.matches?.('select[name="category_id"]') || !evt.target.form) return;
  const p = suggestParts(evt.target.form.querySelector('.suggest'));
  if (p?.toggle && p.list.dataset.mode === 'browse') browseSuggestions(p);
});

// The give and stock forms' description box (itemDetails in src/views/partials/items.ts): what the catalog says about
// the item in the field it takes in (hx-include), drawn again as the name changes. For a catalog item, its price,
// weight and category go into the form's Price (Value on the give form), Weight and Category. Picking it fills them
// whatever they hold (a value of the DM's that it matches stays theirs); typing its name only fills a field the DM
// hasn't changed (one still at its default or holding what was filled in before).
// Either way a field the DM changes while the reply is on its way is theirs, and a reply for a name the field no
// longer holds is dropped. When the name stops being a catalog item, a field still holding what was filled in goes
// back to its default, so a new item isn't added to the catalog with another item's price or category.
const DETAIL_FIELDS = { price: 'price', weight: 'weight', category_id: 'categoryId' };
function itemDetailsFor(input) {
  const form = input.id && input.form;
  return form ? form.querySelector(`.item-details[hx-include="#${input.id}"]`) : null;
}
const isItemDetails = (el) => !!el?.classList?.contains('item-details');
const detailFields = (form) =>
  Object.keys(DETAIL_FIELDS)
    .map((name) => form.querySelector(`input[name="${name}"], select[name="${name}"]`))
    .filter(Boolean);
// What the field holds when the form is reset: for a select, the option marked selected in the page, or the first.
function fieldDefault(field) {
  if (field.tagName !== 'SELECT') return field.defaultValue;
  const chosen = [...field.options].find((o) => o.defaultSelected) ?? field.options[0];
  return chosen ? chosen.value : '';
}
function forgetFilledIn(form) {
  forgetMatch(form);
  for (const field of detailFields(form)) {
    if (field.dataset.autofilled === undefined) continue;
    if (field.value === field.dataset.autofilled) field.value = fieldDefault(field);
    delete field.dataset.autofilled;
  }
}

// Changing Weight or Value (Price) for a catalog item makes that its value in this campaign (postedValueChanges in
// src/handlers/give-form.ts). Only a field the DM edits once the description box has shown that item counts, so a
// value typed for another name, or one sent before the box caught up, never changes the item. The form sends them as
// `changed`, and only while its name is still the item the box showed.
function forgetMatch(form) {
  delete form.dataset.qmMatched;
  for (const field of detailFields(form)) delete field.dataset.qmEdited;
}
function noteFieldEdit(evt) {
  const field = evt.target;
  const form = field?.form;
  if (!form?.dataset.qmMatched || !detailFields(form).includes(field)) return;
  field.dataset.qmEdited = '1';
}
document.addEventListener('input', noteFieldEdit);
document.addEventListener('change', noteFieldEdit);
document.addEventListener('htmx:config:request', (evt) => {
  const { ctx } = evt.detail;
  const form = ctx.sourceElement;
  if (form.tagName !== 'FORM') return;
  const box = form.querySelector('.item-details');
  if (!box || !form.dataset.qmMatched || form.dataset.qmMatched !== detailsName(box)) return;
  const edited = detailFields(form).filter((field) => field.dataset.qmEdited === '1').map((field) => field.name);
  if (edited.length) ctx.request.body.set('changed', edited.join(','));
});
function detailsName(box) {
  const input = document.querySelector(box.getAttribute('hx-include'));
  return input ? input.value.trim().toLowerCase() : '';
}
document.addEventListener('htmx:before:request', (evt) => {
  const { ctx } = evt.detail;
  const box = ctx.sourceElement;
  if (!isItemDetails(box)) return;
  ctx.qmItem = detailsName(box);
  ctx.qmPick = !!ctx.sourceEvent.detail?.pick;
  ctx.qmFields = detailFields(box.closest('form')).map((field) => field.value);
});
document.addEventListener('htmx:before:swap', (evt) => {
  const { ctx } = evt.detail;
  if (isItemDetails(ctx.target) && ctx.qmItem !== detailsName(ctx.target)) evt.preventDefault();
});
document.addEventListener('htmx:after:swap', (evt) => {
  const { ctx } = evt.detail;
  const box = ctx.target;
  if (!isItemDetails(box) || ctx.swap === 'none') return;
  const info = box.querySelector('[data-found]');
  const form = box.closest('form');
  if (!info || !form) return;
  if (info.dataset.found !== '1') {
    forgetFilledIn(form);
    return;
  }
  forgetMatch(form);
  form.dataset.qmMatched = ctx.qmItem;
  detailFields(form).forEach((field, i) => {
    if (field.value !== ctx.qmFields[i]) return;
    const mine = field.value !== fieldDefault(field) && field.value !== field.dataset.autofilled;
    if (mine && !ctx.qmPick) return;
    const value = info.dataset[DETAIL_FIELDS[field.name]];
    if (value === undefined || (field.tagName === 'SELECT' && !field.querySelector(`option[value="${value}"]`))) return;
    // The DM's own value that the pick agrees with stays theirs, so editing the name later doesn't take it out.
    if (mine && field.value === value) return;
    field.value = value;
    field.dataset.autofilled = value;
  });
});

// An item's description in a pack or stash row (inventoryRow in src/views/partials/pack.ts, packRow in
// src/views/player/pack.ts) stays open when htmx draws the row again, as − / + do, so reading it while changing the
// count doesn't fold it away. Kept by the row's id.
const openDescriptions = new Set();
document.addEventListener(
  'toggle',
  (evt) => {
    const row = evt.target.matches?.('details.item-desc') && evt.target.closest('tr[id]');
    if (!row) return;
    if (evt.target.open) openDescriptions.add(row.id);
    else openDescriptions.delete(row.id);
  },
  true,
);
htmx.onLoad((elt) => {
  if (!elt.querySelectorAll) return;
  for (const desc of elt.querySelectorAll('details.item-desc')) {
    const row = desc.closest('tr[id]');
    if (row && openDescriptions.has(row.id)) desc.open = true;
  }
});

// − / + steppers (stepper in src/views/partials/common.ts). A tap shows its change straight away; the taps are sent as
// one change once they stop for STEP_WAIT_MS. Each reply redraws the buttons, so this is also what keeps quick taps from
// being lost, and the history gets one entry for them. Taps made while a change is on its way are kept for the
// stepper's next drawing, found by its key, and sent after it. A reply that changes nothing (a refusal) puts the count
// back as it was drawn.
// Taps still waiting go before anything else the page asks for (sending the cart straight after +, or a link to another
// page), without a redraw, which could take away what that request comes from. (See the htmx:confirm listener above.)
const STEP_WAIT_MS = 500;
const steps = new Map(); // key → { pending, timer, sending: the request on its way, or null }
const stepperFor = (key) => [...document.querySelectorAll('.stepper[data-step-key]')].find((s) => s.dataset.stepKey === key);
function showStep(key) {
  const stepper = stepperFor(key);
  if (!stepper) return;
  const output = stepper.querySelector('output');
  const shown = Number(output.dataset.count) + (steps.get(key)?.pending ?? 0);
  output.textContent = String(shown);
  const less = stepper.querySelector('[data-step="-1"]');
  if (shown <= Number(stepper.dataset.stepMin)) less.setAttribute('aria-disabled', 'true');
  else less.removeAttribute('aria-disabled');
}
function stepValues(stepper, delta) {
  return { ...JSON.parse(stepper.dataset.stepVals || '{}'), delta };
}
// Send a stepper's waiting taps. Quietly, the reply isn't drawn: the count it was drawn with takes the change instead.
function sendStep(key, quietly = false) {
  const state = steps.get(key);
  const stepper = stepperFor(key);
  if (!state || state.sending) return state?.sending;
  clearTimeout(state.timer);
  if (!stepper || state.pending === 0) {
    steps.delete(key);
    showStep(key);
    return null;
  }
  const values = stepValues(stepper, state.pending);
  const focused = [...stepper.querySelectorAll('[data-step]')].indexOf(document.activeElement);
  const quietDelta = quietly ? state.pending : 0;
  state.pending = 0;
  state.sending = htmx
    .ajax('POST', stepper.dataset.stepUrl, {
      source: stepper,
      target: stepper.closest(stepper.dataset.stepTarget),
      swap: quietly ? 'none' : 'outerHTML',
      values,
      qmQuietDelta: quietDelta, // kept on the request's ctx, for the listener below
    })
    .finally(() => {
      state.sending = null;
      // The buttons were drawn again; give the keyboard's focus back to the one it was on.
      const now = stepperFor(key);
      if (now && focused >= 0 && !now.contains(document.activeElement)) now.querySelectorAll('[data-step]')[focused]?.focus({ preventScroll: true });
      showStep(key);
      if (state.pending === 0) steps.delete(key);
      else state.timer = setTimeout(() => sendStep(key), STEP_WAIT_MS);
    });
  return state.sending;
}
document.addEventListener('htmx:before:swap', (evt) => {
  const { ctx } = evt.detail;
  // A refusal comes back with HX-Reswap: none, and shows its own toast.
  if (!ctx.qmQuietDelta || ctx.hx.reswap === 'none') return;
  const output = ctx.sourceElement.querySelector('output');
  output.dataset.count = String(Number(output.dataset.count) + ctx.qmQuietDelta);
});
const stepsWaiting = () => [...steps.values()].some((s) => s.pending !== 0 || s.sending);
async function sendAllSteps() {
  while (stepsWaiting()) {
    await Promise.all([...steps.keys()].map((key) => sendStep(key, true)));
  }
}
document.addEventListener('click', (evt) => {
  const button = evt.target.closest?.('.stepper [data-step]');
  if (!button || button.getAttribute('aria-disabled') === 'true') return;
  const key = button.closest('.stepper').dataset.stepKey;
  const state = steps.get(key) ?? { pending: 0, timer: 0, sending: null };
  steps.set(key, state);
  state.pending += Number(button.dataset.step);
  showStep(key);
  clearTimeout(state.timer);
  state.timer = setTimeout(() => sendStep(key), STEP_WAIT_MS);
});
// A stepper drawn while taps wait to go (a reply came back) shows them.
htmx.onLoad((elt) => {
  for (const stepper of elt.querySelectorAll?.('.stepper[data-step-key]') ?? []) {
    if (steps.has(stepper.dataset.stepKey)) showStep(stepper.dataset.stepKey);
  }
});

document.addEventListener('reset', (evt) => {
  // The form's fields go back to their defaults, so nothing in them is filled in any more. Once they have, draw the
  // description box again for the emptied item field.
  for (const field of evt.target.querySelectorAll('[data-autofilled]')) delete field.dataset.autofilled;
  for (const box of evt.target.querySelectorAll('.item-details')) {
    const input = document.querySelector(box.getAttribute('hx-include'));
    if (input) setTimeout(() => htmx.trigger(input, 'qm-item-changed'), 0);
  }
  for (const box of evt.target.querySelectorAll('.suggest')) {
    const p = suggestParts(box);
    if (!p) continue;
    p.list.innerHTML = '';
    p.list.dataset.mode = '';
    closeSuggestions(p);
  }
});

// Network trouble: let the user know instead of failing silently.
// htmx:error also covers scripts that fail, and swaps; a request that never got its reply is one with no text.
document.addEventListener('htmx:error', (evt) => {
  const { ctx } = evt.detail;
  if (ctx && ctx.text === undefined) showToast('Could not reach the server. Check your connection.', 'error');
});
document.addEventListener('htmx:response:error', (evt) => {
  const { ctx } = evt.detail;
  if (!restoringHistory(ctx)) showToast(`The server had trouble (${ctx.response.status}). Try again.`, 'error');
});

// Flash messages rendered with the page fade out like toasts. A module runs before DOMContentLoaded, as a deferred
// script did.
function initPageToasts() {
  container()?.querySelectorAll('.toast').forEach(dismissLater);
}
document.addEventListener('DOMContentLoaded', initPageToasts);
document.addEventListener('htmx:after:settle', (evt) => {
  if (evt.target === document.body) initPageToasts();
});

// Importing a CSV file (csvFields in src/views/partials/csv.ts). A file chosen is read into the text box, which
// is what's sent: the app's forms are urlencoded, so the file itself can't be.
document.addEventListener('change', (evt) => {
  const input = evt.target;
  if (!input.matches?.('input[type="file"][data-csv-into]')) return;
  const box = document.getElementById(input.dataset.csvInto);
  const file = input.files?.[0];
  if (!box || !file) return;
  file.arrayBuffer().then(
    (bytes) => {
      box.value = textOf(new Uint8Array(bytes));
      box.dispatchEvent(new Event('input', { bubbles: true }));
    },
    () => showToast('That file couldn’t be read. Paste its text instead.', 'error'),
  );
});

// A file's text: UTF-8, or the UTF-16 of Excel's "Unicode Text", or else what its plain "CSV (Comma delimited)" is
// written in on Windows, whose curly quotes and accents aren't UTF-8.
function textOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

// An import's review page is kept in this tab (sessionStorage) as it's filled in, so Back, a reload or a link away from
// it loses nothing: the page its form is on offers to carry on with it (src/views/partials/csv.ts). It's kept until
// it's added, which that page is told by its import_id, or cancelled.
const draftKey = (draft) => 'qm-import:' + draft;
let draftTimer = 0;
let draftForm = null;
function saveDraft() {
  clearTimeout(draftTimer);
  if (!draftForm) return;
  const fields = new URLSearchParams(new FormData(draftForm));
  fields.delete('_csrf');
  try {
    sessionStorage.setItem(draftKey(draftForm.dataset.importDraft), fields.toString());
  } catch {
    // No room for it, or storage is off: the import works, but can't be carried on with.
  }
}
function changedDraft(field) {
  const form = field.form?.closest('[data-import-draft]');
  if (!form) return;
  draftForm = form;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 400);
}
function forgetDraft(draft) {
  clearTimeout(draftTimer);
  draftForm = null;
  try {
    sessionStorage.removeItem(draftKey(draft));
  } catch {
    // Storage is off, so nothing was kept.
  }
}
function readDraft(draft) {
  try {
    const kept = sessionStorage.getItem(draftKey(draft));
    return kept === null ? null : new URLSearchParams(kept);
  } catch {
    return null;
  }
}
// A page has arrived: keep a review page as it came, or offer the one that was left.
function initImports() {
  saveDraftLeft();
  draftForm = document.querySelector('form[data-import-draft]');
  saveDraft();
  for (const offer of document.querySelectorAll('form[data-import-resume]')) {
    const kept = readDraft(offer.dataset.importResume);
    if (!kept) continue;
    if (offer.dataset.importDone.split(' ').includes(kept.get('import_id'))) forgetDraft(offer.dataset.importResume);
    else offer.hidden = false;
  }
}
// A change made just before leaving may still be waiting out its delay. The form is whole even once it's off the page.
function saveDraftLeft() {
  if (draftForm && !draftForm.isConnected) saveDraft();
}
document.addEventListener('DOMContentLoaded', initImports);
document.addEventListener('htmx:after:settle', (evt) => {
  if (evt.target === document.body) initImports();
});
window.addEventListener('pagehide', saveDraft);
for (const type of ['input', 'change']) document.addEventListener(type, (evt) => changedDraft(evt.target));
document.addEventListener(
  'submit',
  (evt) => {
    // Carry on: post the review page's fields as it would have. The page they bring replaces this one.
    const offer = evt.target;
    if (!offer.matches('form[data-import-resume]') || offer.dataset.filled) return;
    offer.dataset.filled = '1';
    for (const [name, value] of readDraft(offer.dataset.importResume) ?? []) {
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = name;
      field.value = value;
      offer.append(field);
    }
  },
  true,
);
document.addEventListener('click', (evt) => {
  const discard = evt.target.closest?.('[data-import-discard]');
  if (!discard) return;
  forgetDraft(discard.dataset.importDiscard);
  const offer = discard.closest('form[data-import-resume]');
  if (offer) offer.hidden = true;
});

// Enter in a field would press the form's first button and add everything, with whatever was being searched for.
document.addEventListener('keydown', (evt) => {
  if (evt.key === 'Enter' && evt.target.matches?.('form[data-import-draft] input')) evt.preventDefault();
});

// On the import's review page, say which catalog item a line will now use, once one is picked for it.
function noteImportChoice(input, name) {
  const row = input.closest('.import-row');
  if (!row) return;
  sayImportUses(row, `Will use the catalog’s ${name}.`);
  for (const b of row.querySelectorAll('[data-use-item]')) b.setAttribute('aria-pressed', String(b.dataset.useItem === name));
  changedDraft(input);
}
function sayImportUses(row, text) {
  const status = row.querySelector('.import-status');
  if (!status) return;
  status.dataset.was ??= status.textContent;
  status.textContent = text ?? status.dataset.was;
}
// Typed over, the name may be no catalog item's. The name the page came with has what the page said about it.
document.addEventListener('input', (evt) => {
  const input = evt.target;
  const row = input.matches?.('[role="combobox"]') && input.closest('.import-row');
  if (!row) return;
  sayImportUses(row, input.value === input.defaultValue ? null : '');
  for (const b of row.querySelectorAll('[data-use-item]')) b.setAttribute('aria-pressed', 'false');
});
// "Did you mean" on a line not in the catalog: use that catalog item's name instead.
document.addEventListener('click', (evt) => {
  const button = evt.target.closest?.('[data-use-item]');
  const input = button?.closest('.suggest-scope')?.querySelector('[role="combobox"]');
  if (!input) return;
  input.value = button.dataset.useItem;
  noteImportChoice(input, button.dataset.useItem);
});
