// Comma-separated values, as spreadsheets write and read them (RFC 4180): fields with commas, quotes or line breaks
// are quoted, and a quote inside one is doubled.

/** One record of a CSV file: its fields, and the line of the file it starts on (from 1). */
export interface CsvRecord {
  line: number;
  fields: string[];
}

/** The characters that make a spreadsheet read a cell as a formula, and the tab and return some read the same way. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * Parse CSV text into records. A byte order mark is skipped, \r\n, \n and \r all end a record, and a quote only
 * opens a quoted field at its start (elsewhere it's an ordinary character, as spreadsheets read it). Blank lines are
 * left out. Each field is trimmed, and an apostrophe toCsv() put before a formula character comes off again.
 */
export function parseCsv(text: string): CsvRecord[] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let inQuotes = false;
  let line = 1;
  let start = 1;

  const endField = () => {
    const value = quoted ? field : field.trim();
    fields.push(/^'[=+\-@]/.test(value) ? value.slice(1) : value);
    field = '';
    quoted = false;
  };
  const endRecord = () => {
    endField();
    if (fields.some((f) => f !== '')) records.push({ line: start, fields });
    fields = [];
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++;
        field += c;
      }
      continue;
    }
    if (c === '"' && field.trim() === '' && !quoted) {
      field = '';
      quoted = true;
      inQuotes = true;
    } else if (c === ',') {
      endField();
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRecord();
      line++;
      start = line;
    } else if (!(quoted && /\s/.test(c))) {
      // Space after a closing quote is dropped; anything else after it joins the field, as spreadsheets do.
      field += c;
    }
  }
  if (field !== '' || fields.length > 0 || quoted) endRecord();
  return records;
}

/** One field, quoted if it has to be, with an apostrophe in front of anything a spreadsheet would run as a formula. */
function csvField(value: string | number): string {
  let text = String(value);
  if (typeof value === 'string' && FORMULA_START.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Records as CSV text, each line ended with \r\n, as RFC 4180 has it. */
export function toCsv(records: readonly (readonly (string | number)[])[]): string {
  return records.map((r) => r.map(csvField).join(',') + '\r\n').join('');
}
