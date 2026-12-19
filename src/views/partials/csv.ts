import type { Ctx } from '../../http/context.js';
import { html, type Html } from '../../lib/html.js';

/**
 * The fields of a form that takes a CSV file, posted as `csv`. The app's forms are urlencoded, so the file itself isn't
 * sent: assets/app.js reads a chosen file into the text box, where it can also be pasted.
 */
export function csvFields(placeholder: string): Html {
  return html`<label class="field">CSV file
      <input type="file" accept=".csv,.txt,text/csv,text/plain" data-csv-into="import-csv">
    </label>
    <label class="field" for="import-csv">Or paste it here</label>
    <textarea id="import-csv" name="csv" rows="5" required spellcheck="false" style="font-family:monospace"
      placeholder="${placeholder}"></textarea>`;
}

/**
 * An import's review form around `content`, posting to `action`. assets/app.js keeps what's on it in the browser tab as
 * `draft`, for resumeImport() to offer, and stops Enter in a field from adding everything. Its buttons lock while it's
 * sent, and `id` lets the server add it only once.
 */
export function reviewForm(ctx: Ctx, p: { action: string; draft: string; id: string }, content: Html): Html {
  return html`<form method="post" action="${ctx.url(p.action)}" class="card-stack" id="import-review" data-import-draft="${p.draft}" hx-disable="#import-review button">
    ${ctx.csrfField()}
    <input type="hidden" name="import_id" value="${p.id}">
    ${content}
  </form>`;
}

/** The offer to carry on with an import left unfinished in this tab. Hidden until assets/app.js finds one kept as `draft`. */
export function resumeImport(ctx: Ctx, p: { action: string; draft: string }): Html {
  return html`<form method="post" action="${ctx.url(p.action)}" class="card card-dashed" data-import-resume="${p.draft}"
    data-import-done="${(ctx.session.imports_done ?? []).join(' ')}" hidden>
    ${ctx.csrfField()}
    <input type="hidden" name="action" value="check">
    <div class="form-row" style="align-items:center">
      <span class="grow">You left an import from a CSV file unfinished.</span>
      <button class="btn btn-primary" type="submit">Carry on with it</button>
      <button class="link-btn" type="button" data-import-discard="${p.draft}">Discard it</button>
    </div>
  </form>`;
}
