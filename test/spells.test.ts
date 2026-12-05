import { describe, expect, it } from 'vitest';
import { scrollLevel, spellLevelName, spellSuggestions } from '../src/repo/spells.js';

describe('scrollLevel', () => {
  it('reads a scroll’s level from its name', () => {
    expect(scrollLevel('Spell scroll (3rd level)')).toBe(3);
    expect(scrollLevel('Scroll, 3rd-level spell')).toBe(3);
    expect(scrollLevel('Level 3 scroll')).toBe(3);
    expect(scrollLevel('Scroll (lvl. 7)')).toBe(7);
    expect(scrollLevel('Spell Scroll (Cantrip)')).toBe(0);
    expect(scrollLevel('Scroll (0-level)')).toBe(0);
    expect(scrollLevel('Spell scroll')).toBe(-1);
    expect(scrollLevel('Scroll case')).toBeNull();
    expect(scrollLevel('Longsword')).toBeNull();
  });

  it('names spell levels', () => {
    expect([1, 2, 3, 4, 11].map(spellLevelName)).toEqual(['1st', '2nd', '3rd', '4th', '11th']);
  });
});

describe('spellSuggestions', () => {
  it('offers 5e spells of the scroll’s level first, then lower ones cast at its level', () => {
    // Not Fire Shield (4th level, too high) or Fire Bolt (a cantrip).
    expect(spellSuggestions('5e', 3, 'fire')).toEqual([
      ['Fireball', '3rd level'],
      ['Faerie Fire', '1st level, cast at 3rd'],
    ]);
  });

  it('matches a straight apostrophe to the SRD’s curly one', () => {
    expect(spellSuggestions('5e', 1, "hunter's")).toEqual([['Hunter’s Mark', '1st level']]);
  });

  it('puts cantrips only on cantrip scrolls', () => {
    expect(spellSuggestions('5e', 0, 'fire bolt')).toEqual([['Fire Bolt', 'Cantrip']]);
    expect(spellSuggestions('5e', 1, 'fire bolt')).toEqual([]);
  });

  it('notes which 3.5e lists have the spell at the scroll’s level, and the level when the scroll gives none', () => {
    expect(spellSuggestions('3.5e', 0, 'acid splash')).toEqual([['Acid Splash', 'Sor/Wiz']]);
    expect(spellSuggestions('3.5e', -1, 'acid splash')).toEqual([['Acid Splash', 'Sor/Wiz 0']]);
  });

  it('has nothing for systems without a spell list, or an empty search', () => {
    expect(spellSuggestions('pf2e', 1, 'fire')).toEqual([]);
    expect(spellSuggestions('5e', 1, '')).toEqual([]);
  });
});
