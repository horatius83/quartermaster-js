import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from '../src/lib/csv.js';
import { readCatalogCsv } from '../src/repo/catalog-csv.js';
import { parseImportPrice, parseWeight } from '../src/repo/csv-import.js';
import { readPackCsv } from '../src/repo/pack-csv.js';
import type { Category } from '../src/repo/types.js';

const fields = (text: string) => parseCsv(text).records.map((r) => r.fields);

describe('parseCsv', () => {
  it('reads plain and quoted fields, any line ending, and skips blank lines', () => {
    expect(fields('a,b\r\n\r\n"c, d","say ""hi"""\nlast')).toEqual([['a', 'b'], ['c, d', 'say "hi"'], ['last']]);
    expect(fields('x\ry')).toEqual([['x'], ['y']]);
  });

  it('keeps line breaks inside quotes, and counts lines for each record', () => {
    const { records } = parseCsv('Item\n"Rope,\nhempen",2\nTorch');
    expect(records.map((r) => r.line)).toEqual([1, 2, 4]);
    expect(records[1]!.fields).toEqual(['Rope,\nhempen', '2']);
  });

  it('drops a byte order mark, trims unquoted fields and keeps an empty last field', () => {
    expect(fields('﻿ Item , Qty \nTorch,')).toEqual([['Item', 'Qty'], ['Torch', '']]);
  });

  it('reads a quote that isn’t at the start of a field as itself', () => {
    expect(fields('5" dagger,1')).toEqual([['5" dagger', '1']]);
  });

  it('keeps the spaces in text after a closing quote, but not at its end', () => {
    expect(fields('"Dawnbringer" of the east ,"Rope" ,1')).toEqual([['Dawnbringer of the east', 'Rope', '1']]);
  });

  it('says where a quote that’s never closed starts', () => {
    expect(parseCsv('Item,Notes\n"a\nb",1\nRope,"50 ft\nTorch,5').unclosedQuote).toBe(4);
    expect(parseCsv('Rope,"50 ft"').unclosedQuote).toBeNull();
  });

  it('takes another separator', () => {
    expect(parseCsv('a;"b;c";1,5', ';').records[0]!.fields).toEqual(['a', 'b;c', '1,5']);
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

describe('finding the columns', () => {
  const names = (text: string) => readPackCsv(text, CATS).lines.map((l) => l.name);

  it('tells commas, semicolons and tabs apart, by the header or by every line having them', () => {
    const want = { name: 'Lantern', categoryId: 1, price: '5 gp' };
    for (const text of ['Name;Category;Price\nLantern;weapon;5 gp', 'Name\tCategory\tPrice\nLantern\tweapon\t5 gp', 'Name;Category;Price;Notes, misc\nLantern;weapon;5 gp;']) {
      expect(readCatalogCsv(text, CATS).lines).toMatchObject([want]);
    }
    expect(names('Torch\t5\nRope, hempen\t1')).toEqual(['Torch', 'Rope, hempen']);
    expect(names('Torch;5\nRope;1')).toEqual(['Torch', 'Rope']);
    // A semicolon in a comma file, or in a plain list of names, is only text.
    expect(readPackCsv('Item,Notes\nRope,50 ft; silk; strong', CATS).lines[0]!.notes).toBe('50 ft; silk; strong');
    expect(names('Torch,5,,,,"lit; smoky"\nRope,1,,,,new; dry')).toEqual(['Torch', 'Rope']);
    expect(names('Item\nRope; silk\nTorch')).toEqual(['Rope; silk', 'Torch']);
  });

  it('refuses a file whose quote is never closed', () => {
    const { lines, error } = readPackCsv('Item,Quantity,Notes\nRope,1,"50 ft\nTorch,5,', CATS);
    expect(lines).toEqual([]);
    expect(error).toContain('Line 2');
  });

  it('reads bare prices in the coin the header names, and refuses weights in other units', () => {
    const price = (header: string, cell: string) => readCatalogCsv(`Name,${header}\nLantern,"${cell}"`, CATS).lines[0]!.price;
    expect(price('Price (sp)', '5')).toBe('5 sp');
    expect(price('Cost in copper', '1,500')).toBe('1,500 cp');
    expect(price('cost_cp', '7')).toBe('7 cp');
    expect(price('Price (sp)', '5 gp')).toBe('5 gp');
    expect(price('Price (gp/sp)', '5')).toBe('5');
    expect(price('Price', '5')).toBe('5');
    expect(parseImportPrice(price('Price (pp)', '5'))).toBeNull();
    const weight = (header: string) => readCatalogCsv(`Name,${header}\nLantern,2`, CATS).lines[0]!.weight;
    expect(weight('Weight (lb)')).toBe('2');
    expect(parseWeight(weight('Weight (kg)'))).toBeNull();
    expect(readPackCsv('Item,Weight (kg)\nLantern,2', CATS).lines[0]!.problems[0]).toContain('2 kg');
  });

  it('prefers the plainest of two headers for a column, and lists the other as not used', () => {
    const read = (text: string) => readCatalogCsv(text, CATS);
    expect(read('Name,Type,Category\nLantern,Weapon,Magic item')).toMatchObject({ ignored: ['Type'], lines: [{ categoryId: 7 }] });
    expect(read('Name,Cost notes,Price (gp)\nLantern,cheap,5')).toMatchObject({ ignored: ['Cost notes'], lines: [{ price: '5 gp' }] });
    expect(read('Name,Weight total,Weight each (lb)\nLantern,20,2')).toMatchObject({ ignored: ['Weight total'], lines: [{ weight: '2' }] });
    expect(readPackCsv('Item,Remarks\nRope,cursed', CATS).ignored).toEqual(['Remarks']);
  });
});

describe('cells', () => {
  it('takes commas out of a quantity only where they group thousands', () => {
    const quantity = (q: string) => readPackCsv(`Item,Qty\nRope,"${q}"`, CATS).lines[0]!;
    expect(quantity('1,000')).toMatchObject({ quantity: '1000', problems: [] });
    for (const q of ['2,5', '1,0', '10,00']) {
      expect(quantity(q).quantity).toBe('1');
      expect(quantity(q).problems).toHaveLength(1);
    }
  });

  it('turns line breaks into spaces, and between tags into commas, but keeps a description’s', () => {
    expect(readPackCsv('Item,Notes\nRope,"50 ft\r\nsilk"', CATS).lines[0]!.notes).toBe('50 ft silk');
    const [line] = readCatalogCsv('Name,Tags,Description\nRope,"light,\nmagic\nlong","One\r\ntwo"', CATS).lines;
    expect(line).toMatchObject({ tags: 'light, magic, long', description: 'One\ntwo' });
  });

  it('keeps names and notes that are too long, saying so', () => {
    const [line] = readPackCsv(`Item,Notes\n${'n'.repeat(151)},${'x'.repeat(256)}`, CATS).lines;
    expect(line!.name).toHaveLength(151);
    expect(line!.notes).toHaveLength(256);
    expect(line!.problems).toHaveLength(2);
  });

  it('gets through a very long weight, price or cell quickly', () => {
    const start = performance.now();
    expect(parseWeight('1' + ' '.repeat(300_000) + 'x')).toBeNull();
    expect(parseImportPrice('1' + ',111'.repeat(100_000))).toBeNull();
    parseCsv('a"'.repeat(250_000));
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
