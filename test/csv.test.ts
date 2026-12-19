import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from '../src/lib/csv.js';
import { readPackCsv } from '../src/repo/pack-csv.js';
import type { Category } from '../src/repo/types.js';

const fields = (text: string) => parseCsv(text).map((r) => r.fields);

describe('parseCsv', () => {
  it('reads plain and quoted fields, any line ending, and skips blank lines', () => {
    expect(fields('a,b\r\n\r\n"c, d","say ""hi"""\nlast')).toEqual([['a', 'b'], ['c, d', 'say "hi"'], ['last']]);
    expect(fields('x\ry')).toEqual([['x'], ['y']]);
  });

  it('keeps line breaks inside quotes, and counts lines for each record', () => {
    const records = parseCsv('Item\n"Rope,\nhempen",2\nTorch');
    expect(records.map((r) => r.line)).toEqual([1, 2, 4]);
    expect(records[1]!.fields).toEqual(['Rope,\nhempen', '2']);
  });

  it('drops a byte order mark, trims unquoted fields and keeps an empty last field', () => {
    expect(fields('﻿ Item , Qty \nTorch,')).toEqual([['Item', 'Qty'], ['Torch', '']]);
  });

  it('reads a quote that isn’t at the start of a field as itself', () => {
    expect(fields('5" dagger,1')).toEqual([['5" dagger', '1']]);
  });
});

describe('toCsv', () => {
  it('quotes what needs it and guards formulas, and parseCsv reads it all back', () => {
    const rows = [
      ['Item', 'Notes'],
      ['Rope, hempen', 'says "hi"'],
      ['Wand', '+1, attuned'],
      ['=SUM(A1)', '@me'],
      ['Multi', 'line\nnote'],
    ];
    const text = toCsv(rows);
    expect(text).toContain('"Rope, hempen","says ""hi"""\r\n');
    expect(text).toContain(`Wand,"'+1, attuned"`);
    expect(text).toContain(`'=SUM(A1),'@me`);
    expect(fields(text)).toEqual(rows);
  });
});

const CATS: Category[] = [
  { id: 1, name: 'Weapon', slug: 'weapon' },
  { id: 5, name: 'Adventuring Gear', slug: 'gear' },
  { id: 7, name: 'Magic Item', slug: 'magic' },
] as Category[];

describe('readPackCsv', () => {
  it('reads columns by their header, in any order, ignoring ones it doesn’t know', () => {
    const { lines, error } = readPackCsv('Notes,Qty,Colour,Name,Price,Weight (lb),Type\n+1,2,red,Longsword,15 gp,3 lb,weapons', CATS);
    expect(error).toBeNull();
    expect(lines).toEqual([{ line: 2, name: 'Longsword', quantity: '2', notes: '+1', categoryId: 1, weight: '3', value: '15 gp', problems: [] }]);
  });

  it('reads a file without a header in the export’s column order', () => {
    const { lines } = readPackCsv('Torch,5\nRope,,Adventuring gear', CATS);
    expect(lines.map((l) => [l.name, l.quantity, l.categoryId])).toEqual([
      ['Torch', '5', null],
      ['Rope', '1', 5],
    ]);
  });

  it('notes what it couldn’t read on the line, and carries on', () => {
    const { lines } = readPackCsv('Item,Quantity,Category,Weight,Value\nWand,lots,Wands,heavy,cheap\nArrow,x20,,,', CATS);
    expect(lines[0]!.quantity).toBe('1');
    expect(lines[0]!.weight).toBe('');
    expect(lines[0]!.value).toBe('');
    expect(lines[0]!.problems).toHaveLength(4);
    expect(lines[0]!.problems[0]).toContain('“lots”');
    expect(lines[1]!.quantity).toBe('20');
  });

  it('skips lines with no item, and refuses a file with none, or a header without an item column', () => {
    expect(readPackCsv('Item,Qty\n,3\nTorch,1', CATS).lines.map((l) => l.name)).toEqual(['Torch']);
    expect(readPackCsv('Item,Qty\n,3', CATS).error).toContain('No items');
    expect(readPackCsv('', CATS).error).toContain('nothing in it');
    expect(readPackCsv('Thing,Qty,Notes\nTorch,1,', CATS).error).toContain('none is Item or Name');
  });
});
