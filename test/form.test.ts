import { describe, expect, it } from 'vitest';
import { formList, parseForm } from '../src/http/form.js';

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

describe('parseForm', () => {
  it('reads plain fields, the last of a repeated one winning, as PHP does', () => {
    expect(plain(parseForm('a=1&b=two+words&a=3&c=%E2%80%99'))).toEqual({ a: '3', b: 'two words', c: '’' });
  });

  it('keeps the keys of name[key], which qs turned into a compacted array', () => {
    expect(plain(parseForm('pct[5]=90&pct[9]=80'))).toEqual({ pct: { 5: '90', 9: '80' } });
  });

  it('appends name[] in order, after any numeric keys', () => {
    expect(plain(parseForm('tag[]=b&tag[]=a&x[3]=c&x[]=d'))).toEqual({ tag: { 0: 'b', 1: 'a' }, x: { 3: 'c', 4: 'd' } });
  });

  it('nests deeper names, and lets a list replace a plain field', () => {
    expect(plain(parseForm('a[b][c]=1&a[b][]=2&d=x&d[]=y'))).toEqual({ a: { b: { c: '1', 0: '2' } }, d: { 0: 'y' } });
  });

  it('treats names without a complete [..] as plain', () => {
    expect(plain(parseForm('a[b=1&[c]=2&e]=3'))).toEqual({ 'a[b': '1', '[c]': '2', 'e]': '3' });
  });

  it('can’t reach the object prototype', () => {
    const f = parseForm('__proto__[polluted]=1&constructor[prototype][x]=2');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
    expect(Object.getPrototypeOf(f)).toBeNull();
  });
});

describe('formList', () => {
  it('reads a field as a list, as PHP’s (array) cast does', () => {
    expect(formList(parseForm('a[]=1&a[]=2').a)).toEqual(['1', '2']);
    expect(formList('x')).toEqual(['x']);
    expect(formList(undefined)).toEqual([]);
    expect(formList(parseForm('a[b][c]=1&a[d]=2').a)).toEqual(['2']);
  });
});
