// All money is stored as an integer number of copper pieces. 1 gp = 10 sp = 100 cp.

export const CP_PER_GP = 100;
export const CP_PER_SP = 10;

/** 1500 → "1,500": rounded to a whole number, thousands grouped with commas. */
export function numberFormat(n: number): string {
  const sign = n < 0 ? '-' : '';
  return sign + String(Math.trunc(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 1234 → "12 gp 3 sp 4 cp". */
export function coins(cp: number): string {
  if (cp === 0) return '0 gp';
  const neg = cp < 0;
  cp = Math.abs(cp);
  const parts: string[] = [];
  const gp = Math.trunc(cp / CP_PER_GP);
  const sp = Math.trunc((cp % CP_PER_GP) / CP_PER_SP);
  const c = cp % CP_PER_SP;
  if (gp) parts.push(numberFormat(gp) + ' gp');
  if (sp) parts.push(sp + ' sp');
  if (c) parts.push(c + ' cp');
  return (neg ? '−' : '') + parts.join(' ');
}

export interface CoinParts {
  gp: number;
  sp: number;
  cp: number;
}

/** Split copper into gold, silver and copper. */
export function coinParts(cp: number): CoinParts {
  return {
    gp: Math.trunc(cp / CP_PER_GP),
    sp: Math.trunc((cp % CP_PER_GP) / CP_PER_SP),
    cp: cp % CP_PER_SP,
  };
}

export function coinsFromParts(gp: number, sp: number, cp: number): number {
  return Math.max(0, gp) * CP_PER_GP + Math.max(0, sp) * CP_PER_SP + Math.max(0, cp);
}

/** Whether trimmed text is a number: an optionally signed decimal, with an optional exponent. */
export function isNumeric(text: string): boolean {
  return /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text.trim());
}

/** Round to a whole number, halves away from zero (Math.round sends -2.5 to -2). */
export function roundHalfAway(n: number): number {
  return Math.sign(n) * Math.round(Math.abs(n));
}

const UNIT = '(?:gp|sp|cp|g|s|c)\\b';

/**
 * Parse a price typed by the DM: "15 gp", "5sp", "1 gp 5 sp", "2.5 gp", or a bare number (gp). Before a coin, thousands
 * may be grouped with commas, as coins() writes them ("1,500 gp"), so a price shown in a field reads back as itself.
 * A bare "1,500" is still refused, since it could as well be a decimal comma.
 * Returns null when the text can't be understood, or is too big to be a number, so callers can fall back to a default.
 * With `whole`, the text must be nothing but the price: "12 gp (was 15 gp)" is refused rather than read as 27 gp.
 */
export function parsePrice(text: string, whole = false): number | null {
  text = text
    .trim()
    .toLowerCase()
    .replace(new RegExp(`(?<=\\d),(?=\\d{3}(?:,\\d{3})*(?:\\.\\d+)?\\s*${UNIT})`, 'g'), '');
  if (text === '') return null;
  if (isNumeric(text)) {
    const cp = parseFloat(text) * CP_PER_GP;
    return Number.isFinite(cp) ? roundHalfAway(cp) : null;
  }
  if (whole && !new RegExp(`^(?:\\d+(?:\\.\\d+)?\\s*${UNIT}\\s*)+$`).test(text)) {
    return null;
  }
  const matches = [...text.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(gp|sp|cp|g|s|c)\\b`, 'g'))];
  if (matches.length === 0) return null;
  let total = 0;
  for (const [, n, unit] of matches) {
    total += parseFloat(n!) * (unit![0] === 'g' ? CP_PER_GP : unit![0] === 's' ? CP_PER_SP : 1);
  }
  return Number.isFinite(total) ? roundHalfAway(total) : null;
}
