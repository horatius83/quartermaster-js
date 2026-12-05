// Form and query-string fields as PHP's $_POST and $_GET read them, which the views were written for.
//
// Express's extended parser (qs) differs in ways that matter here: it turns pct[5]=90&pct[9]=80 into the array
// ['90', '80'], losing the character ids, and it makes a repeated plain field into an array where PHP keeps the last
// value. This follows PHP instead: name=value sets a field (the last one wins), name[]=value appends to a list, and
// name[key]=value sets a key in it, to any depth.

/** A field: text, or a list (PHP's array) of fields, keyed by position or by name. */
export type FormValue = string | FormList;
export interface FormList {
  [key: string]: FormValue;
}

/** The deepest nesting a name may have (a[b][c]…), as PHP's max_input_nesting_level. */
const MAX_DEPTH = 64;

/** Parse an application/x-www-form-urlencoded body or a query string. */
export function parseForm(text: string): FormList {
  const fields: FormList = Object.create(null) as FormList;
  for (const [name, value] of new URLSearchParams(text)) {
    setField(fields, name, value);
  }
  return fields;
}

function setField(fields: FormList, name: string, value: string): void {
  const open = name.indexOf('[');
  // A name without a complete [..] after it is a plain field, as PHP reads "a[b" as the field "a_b" (near enough).
  if (open <= 0 || !name.includes(']', open)) {
    fields[name] = value;
    return;
  }
  const keys: string[] = [];
  let rest = name.slice(open);
  while (rest.startsWith('[') && keys.length < MAX_DEPTH) {
    const close = rest.indexOf(']');
    if (close < 0) break;
    keys.push(rest.slice(1, close));
    rest = rest.slice(close + 1);
  }
  let list = fields;
  let key = name.slice(0, open);
  for (const next of keys) {
    let child = list[key];
    if (typeof child !== 'object') {
      child = Object.create(null) as FormList;
      list[key] = child;
    }
    list = child;
    key = next === '' ? String(nextIndex(list)) : next;
  }
  list[key] = value;
}

/** The position name[]= takes in a list: one past its highest numeric key, as in PHP. */
function nextIndex(list: FormList): number {
  let next = 0;
  for (const k of Object.keys(list)) {
    if (/^(0|[1-9]\d*)$/.test(k)) next = Math.max(next, Number(k) + 1);
  }
  return next;
}

/** A field read as a list of text, as PHP's (array) cast reads one: a list's text values in order, text as a list of one, nothing as none. */
export function formList(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value && typeof value === 'object') return Object.values(value).filter((v): v is string => typeof v === 'string');
  return [];
}
