import { describe, expect, it } from 'vitest';
import { attr, escapeHtml, html, join, raw } from '../src/lib/html.js';
import {
  addressBlock,
  clip,
  filterTags,
  fmtWeight,
  likeContains,
  mergeTags,
  namedWithNotes,
  now,
  parseTags,
  parseTimestamp,
  timeAgo,
} from '../src/lib/text.js';

describe('html templates', () => {
  it('escapes every interpolated value', () => {
    const name = `<script>alert("x")</script> & 'friends'`;
    expect(html`<p>${name}</p>`.value).toBe('<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#039;friends&#039;</p>');
  });

  it('leaves nested templates and raw markup alone', () => {
    const inner = html`<b>${'a<b'}</b>`;
    expect(html`<p>${inner}${raw('<br>')}</p>`.value).toBe('<p><b>a&lt;b</b><br></p>');
  });

  it('renders lists, and nothing for null, undefined and booleans', () => {
    expect(html`<ul>${['a', 'b'].map((x) => html`<li>${x}</li>`)}</ul>`.value).toBe('<ul><li>a</li><li>b</li></ul>');
    expect(html`${null}${undefined}${false}${true}${0}`.value).toBe('0');
  });

  it('joins pieces and writes boolean attributes', () => {
    expect(join(['a', html`<i>b</i>`], ', ').value).toBe('a, <i>b</i>');
    expect(html`<option${attr('selected', true)}>`.value).toBe('<option selected>');
    expect(html`<option${attr('selected', false)}>`.value).toBe('<option>');
    expect(escapeHtml(5)).toBe('5');
  });
});

describe('tags', () => {
  it('reads comma-separated tags: lowercase, single-spaced, sorted, no repeats', () => {
    expect(parseTags('Ranged, simple,ranged')).toEqual(['ranged', 'simple']);
    expect(parseTags('  Two   Handed ,, ')).toEqual(['two handed']);
    expect(parseTags('')).toEqual([]);
  });

  it('sorts by bytes, the way the database does', () => {
    expect(mergeTags(['b', 'a'], ['B', 'é', 'a'])).toEqual(['B', 'a', 'b', 'é']);
  });

  it('reads tag[] filters, ignoring anything that is not text', () => {
    expect(filterTags({ tag: ['Simple', 'ranged', { x: 1 }] })).toEqual(['ranged', 'simple']);
    expect(filterTags({ tag: 'Melee' })).toEqual(['melee']);
    expect(filterTags({})).toEqual([]);
  });
});

describe('text helpers', () => {
  it('cuts to characters, not UTF-16 units', () => {
    expect(clip('a😀b', 2)).toBe('a😀');
    expect(clip('short', 10)).toBe('short');
  });

  it('escapes LIKE wildcards', () => {
    expect(likeContains('50%_off!')).toBe('%50!%!_off!!%');
  });

  it('names an item with its notes', () => {
    expect(namedWithNotes('Spell scroll', 'Magic Missile')).toBe('Spell scroll (Magic Missile)');
    expect(namedWithNotes('Rope', '')).toBe('Rope');
  });

  it.each([
    [3, '3 lb'],
    [2.5, '2.5 lb'],
    [0.25, '0.25 lb'],
    [0, '0 lb'],
    ['1.10', '1.1 lb'],
    [1.005, '1.01 lb'],
  ])('writes the weight %j as %s', (w, text) => {
    expect(fmtWeight(w)).toBe(text);
  });

  it('writes and reads UTC timestamps', () => {
    expect(now(new Date(Date.UTC(2026, 0, 2, 3, 4, 5)))).toBe('2026-01-02 03:04:05');
    expect(parseTimestamp('2026-01-02 03:04:05')).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
  });

  it('says how long ago something happened', () => {
    const at = parseTimestamp('2026-06-01 12:00:00');
    expect(timeAgo('2026-06-01 11:59:30', at)).toBe('just now');
    expect(timeAgo('2026-06-01 11:45:00', at)).toBe('15 min ago');
    expect(timeAgo('2026-06-01 09:00:00', at)).toBe('3 hr ago');
    expect(timeAgo('2026-05-31 06:00:00', at)).toBe('yesterday');
    expect(timeAgo('2026-05-25 12:00:00', at)).toBe('7 days ago');
    expect(timeAgo(null, at)).toBe('');
  });
});

describe('addressBlock', () => {
  it('keeps IPv4 addresses and anything that is not an address', () => {
    expect(addressBlock('203.0.113.5')).toBe('203.0.113.5');
    expect(addressBlock('')).toBe('');
    expect(addressBlock('not an address')).toBe('not an address');
  });

  it('counts an IPv4 address written as IPv6 as the IPv4 one', () => {
    expect(addressBlock('::ffff:203.0.113.5')).toBe('203.0.113.5');
  });

  it('counts IPv6 addresses by their /64', () => {
    expect(addressBlock('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(addressBlock('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(addressBlock('2001:db8::1')).toBe('2001:db8::/64');
    expect(addressBlock('::1')).toBe('::/64');
    expect(addressBlock('fe80:0:0:1::5')).toBe('fe80:0:0:1::/64');
  });
});
