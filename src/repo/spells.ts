// Spell suggestions for a spell scroll's notes on the stock form, from the SRD spell lists in data/.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.js';
import { compareBytes } from '../lib/text.js';

/** The systems whose SRD this app carries. */
export const SRD_RULESETS: readonly string[] = ['5e', '3.5e'];

/** How many spells the stock form's Notes lists at once; the list says how many more there are. */
export const SPELL_SUGGEST_MAX = 12;

/**
 * The systems whose scroll of a level can also hold a lower-level spell, cast at the scroll's level (5e's spell
 * scrolls). In the others a scroll's level is its spell's.
 */
const SCROLL_HOLDS_LOWER_SPELLS: readonly string[] = ['5e'];

/**
 * The spell level of a spell scroll, from its name: "Spell scroll (3rd level)", "Scroll, 3rd-level spell", "Level 3
 * scroll" and "Scroll (lvl 3)" are 3, and a cantrip or 0-level scroll is 0. -1 is a scroll whose name gives no level;
 * null is an item that isn't a scroll.
 */
export function scrollLevel(item: string): number | null {
  if (!/\bscroll\b(?! case)/i.test(item)) {
    return null;
  }
  if (/\bcantrip\b|\b0(?:th)?[- ]?level\b|\b(?:level|lvl)\.?[- ]?0\b/i.test(item)) {
    return 0;
  }
  const m = /\b([1-9])(?:st|nd|rd|th)?[- ]?level\b|\b(?:level|lvl)\.?[- ]?([1-9])\b/i.exec(item);
  if (m) {
    return Number(m[1] ?? m[2]);
  }
  return -1;
}

/** "1st", "2nd", "3rd", "4th"… for a spell level. */
export function spellLevelName(level: number): string {
  return level + ({ 1: 'st', 2: 'nd', 3: 'rd' }[level] ?? 'th');
}

/** A name in the form the SRD lists compare, since DMs usually type a straight apostrophe where the data has a curly one. */
export function srdNameKey(name: string): string {
  return name.replaceAll('’', "'").toLowerCase();
}

/**
 * A system's spells by level. Each level lists its spells as names, or, where a spell's level depends on who casts it
 * (3.5e), as name → the class and domain lists that have it at that level.
 */
type SpellLevels = Record<string, string[] | Record<string, string[]>>;

const spellFiles = new Map<string, SpellLevels | null>();

function spellLevels(ruleset: string): SpellLevels | null {
  if (!spellFiles.has(ruleset)) {
    const file = path.join(ROOT_DIR, 'data', `srd-${ruleset}-spells.json`);
    spellFiles.set(ruleset, fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { levels: SpellLevels }).levels : null);
  }
  return spellFiles.get(ruleset)!;
}

/**
 * The SRD spells a scroll of `level` (as scrollLevel() gives it) can hold whose names contain `search`, as [name, note]
 * pairs: those of its level first, then (where SCROLL_HOLDS_LOWER_SPELLS) lower ones from the highest down, A–Z within
 * each. Cantrips and 0-level spells go only on 0-level scrolls, and a scroll whose name gives no level gets any spell,
 * lowest level first. Systems without a spell list get none. The note says which lists have the spell, or gives its
 * level when the lists don't.
 */
export function spellSuggestions(ruleset: string, level: number, search: string): [string, string][] {
  const levels = SRD_RULESETS.includes(ruleset) ? spellLevels(ruleset) : null;
  if (!levels || search === '') {
    return [];
  }
  const lower = SCROLL_HOLDS_LOWER_SPELLS.includes(ruleset);
  const needle = srdNameKey(search);
  const found = new Map<string, Map<number, string[]>>(); // name → spell level → lists
  for (const [key, spells] of Object.entries(levels)) {
    const spellLevel = Number(key);
    const fits = level < 0 ? true : level === 0 || !lower ? spellLevel === level : spellLevel >= 1 && spellLevel <= level;
    if (!fits) continue;
    const entries: [string, string[]][] = Array.isArray(spells) ? spells.map((name) => [name, []]) : Object.entries(spells);
    for (const [name, lists] of entries) {
      if (srdNameKey(name).includes(needle)) {
        if (!found.has(name)) found.set(name, new Map());
        found.get(name)!.set(spellLevel, lists);
      }
    }
  }
  const rows = [...found].map(([name, byLevel]) => {
    const sorted = new Map([...byLevel].sort((a, b) => a[0] - b[0]));
    return { name, level: [...sorted.keys()][0]!, levels: sorted };
  });
  const cmp = (a: number | boolean, b: number | boolean) => Number(a) - Number(b);
  rows.sort((a, b) =>
    level < 0
      ? cmp(a.level, b.level) || compareBytes(a.name, b.name)
      : cmp(a.level !== level, b.level !== level) || cmp(-a.level, -b.level) || compareBytes(a.name, b.name),
  );
  return rows.map((r) => {
    const lists: string[] = [];
    for (const [spellLevel, atLevel] of r.levels) {
      // A scroll of a known level needs only who has the spell at it; with none known, say at which level.
      for (const list of atLevel) lists.push(level < 0 ? `${list} ${spellLevel}` : list);
    }
    if (lists.length) {
      return [r.name, lists.join(', ')];
    }
    let note = r.level === 0 ? 'Cantrip' : `${spellLevelName(r.level)} level`;
    if (level > 0 && r.level < level) {
      note += `, cast at ${spellLevelName(level)}`;
    }
    return [r.name, note];
  });
}
