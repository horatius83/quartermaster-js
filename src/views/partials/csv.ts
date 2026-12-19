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
