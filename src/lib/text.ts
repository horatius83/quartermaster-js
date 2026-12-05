import { isIP } from 'node:net';

/** Cut $text to $max characters (code points, as PHP's mb_substr counts them). */
export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/** Length in characters (code points), as PHP's mb_strlen counts. */
export function charLength(text: string): number {
  return [...text].length;
}

/** Byte length, as PHP's strlen counts (password minimums use it). */
export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** A LIKE pattern (used with ESCAPE '!') matching text that contains $text, with its own % and _ taken literally. */
export function likeContains(text: string): string {
  return '%' + text.replace(/[!%_]/g, (c) => '!' + c) + '%';
}

/** Compare strings by their bytes, as PHP's sort(SORT_STRING) and a binary collation do. */
export function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Lists of tags as one, without repeats, sorted by bytes the way the database sorts them. */
export function mergeTags(...lists: readonly (readonly string[])[]): string[] {
  return [...new Set(lists.flat())].sort(compareBytes);
}

/** Comma-separated text as tags: lowercase, single-spaced, sorted, no repeats. "Ranged, simple,ranged" → ['ranged', 'simple']. */
export function parseTags(text: string): string[] {
  const tags = text.split(',').map((t) => t.replace(/\s+/gu, ' ').trim().toLowerCase());
  return mergeTags(tags.filter((t) => t !== ''));
}

/** The tags being filtered by, from a request's tag[]=simple&tag[]=ranged (a parsed query string or form body). */
export function filterTags(source: Record<string, unknown>): string[] {
  const raw = source.tag;
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  return parseTags(list.filter((t): t is string => typeof t === 'string').join(','));
}

/** An item's name with its notes, for messages: "Spell scroll (Magic Missile)". */
export function namedWithNotes(name: string, notes: string): string {
  return notes === '' ? name : `${name} (${notes})`;
}

/** 2.5 → "2.5 lb", 3 → "3 lb". */
export function fmtWeight(w: number | string): string {
  return fmtDecimal2(w) + ' lb';
}

/** Rounded to 2 places with trailing zeros dropped: 2.50 → "2.5", 3 → "3". */
export function fmtDecimal2(w: number | string): string {
  // Rounded through the decimal text, so 1.005 comes to 1.01 as PHP's round() makes it (1.005 * 100 is 100.4999…).
  const x = Number(w);
  const scaled = Number(`${x}e2`);
  const n = Number.isFinite(scaled) ? Number(Math.round(scaled) + 'e-2') : Math.round(x * 100) / 100;
  return n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

/** "YYYY-MM-DD HH:MM:SS", in UTC, as stored in every created_at column. */
export function now(at: Date = new Date()): string {
  return at.toISOString().slice(0, 19).replace('T', ' ');
}

/** A stored UTC timestamp as milliseconds since the epoch. */
export function parseTimestamp(ts: string): number {
  return Date.parse(ts.replace(' ', 'T') + 'Z');
}

export function timeAgo(ts: string | null | undefined, nowMs: number = Date.now()): string {
  if (!ts) return '';
  const diff = Math.floor((nowMs - parseTimestamp(ts)) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
  if (diff < 86400) return Math.floor(diff / 3600) + ' hr ago';
  if (diff < 172800) return 'yesterday';
  return Math.floor(diff / 86400) + ' days ago';
}

/** Expand an IPv6 address to its 16 bytes, or null if it isn't one. */
function ipv6Bytes(address: string): number[] | null {
  if (isIP(address) !== 6) return null;
  let text = address.split('%')[0]!;
  // A trailing dotted IPv4 part (::ffff:203.0.113.5) becomes two hex groups.
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    text = text.slice(0, v4.index) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16);
  }
  const [head, tail] = text.includes('::') ? text.split('::') : [text, undefined];
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const groups =
    tail === undefined ? headGroups : [...headGroups, ...Array(8 - headGroups.length - tailGroups.length).fill('0'), ...tailGroups];
  return groups.flatMap((g) => {
    const n = parseInt(g, 16);
    return [n >> 8, n & 0xff];
  });
}

/** Write 16 bytes as compressed IPv6 text, as inet_ntop() does. */
function ipv6Text(bytes: number[]): string {
  const groups = Array.from({ length: 8 }, (_, i) => ((bytes[i * 2]! << 8) | bytes[i * 2 + 1]!).toString(16));
  // The longest run of two or more zero groups becomes "::" (the first one, if two are as long).
  let best = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== '0') {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === '0') j++;
    if (j - i > bestLen && j - i >= 2) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  if (best < 0) return groups.join(':');
  return groups.slice(0, best).join(':') + '::' + groups.slice(best + bestLen).join(':');
}

/**
 * What wrong passwords are counted against for $address: itself for IPv4, its /64 for IPv6 (written like
 * "2001:db8:1:2::/64"), since one IPv6 connection can use any address in its /64. An IPv4 address written as IPv6
 * (::ffff:203.0.113.5) counts as the IPv4 one. Anything else is returned as it is.
 */
export function addressBlock(address: string): string {
  const bytes = ipv6Bytes(address);
  if (!bytes) return address;
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return bytes.slice(12).join('.');
  }
  return ipv6Text([...bytes.slice(0, 8), 0, 0, 0, 0, 0, 0, 0, 0]) + '/64';
}
