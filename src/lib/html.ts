/**
 * HTML templating: views are plain functions returning `html` tagged templates. Every interpolated value is escaped,
 * the way the PHP views wrapped each one in e(), unless it is already Html (another template, or raw() markup).
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#039;',
};

/** Escape text for HTML, as PHP's htmlspecialchars(…, ENT_QUOTES) does. */
export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** Markup that is already safe to output. */
export class Html {
  constructor(readonly value: string) {}

  toString(): string {
    return this.value;
  }
}

/** What a template can interpolate. Nothing, false and true render as nothing, so `${cond && html`…`}` works. */
export type Renderable = Html | string | number | bigint | boolean | null | undefined | readonly Renderable[];

function render(value: Renderable): string {
  if (value === null || value === undefined || value === false || value === true) return '';
  if (value instanceof Html) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  return escapeHtml(value);
}

export function html(strings: TemplateStringsArray, ...values: Renderable[]): Html {
  let out = strings[0]!;
  for (let i = 0; i < values.length; i++) {
    out += render(values[i]!) + strings[i + 1]!;
  }
  return new Html(out);
}

/** Trust markup as it is. Only for strings built from escaped parts or constants. */
export function raw(markup: string): Html {
  return new Html(markup);
}

/** Join several pieces of markup. */
export function join(parts: readonly Renderable[], separator: Renderable = ''): Html {
  const sep = render(separator);
  return new Html(parts.map(render).join(sep));
}

/** ` selected`, ` checked` and the like, when $on. */
export function attr(name: string, on: boolean): Html {
  return new Html(on ? ' ' + name : '');
}
