import { describe, expect, it } from 'vitest';
import { buildPrompt, cleanCloset, validateRecommendation } from './darling';
import type { StylistItem } from './darling';

const item = (id: string, category: string): StylistItem => ({ id, name: id, category, color: '', warmth: '', tags: [], subcategories: [] });
const closet = [
  item('t1', 'top'),
  item('b1', 'bottom'),
  item('s1', 'shoes'),
  item('d1', 'dress'),
  item('a1', 'accessory'),
  item('a2', 'accessory'),
  item('a3', 'accessory'),
  item('a4', 'accessory'),
];

describe('cleanCloset', () => {
  it('keeps only what the stylist needs and drops malformed items', () => {
    const cleaned = cleanCloset([
      { id: 't1', category: 'top', name: '  Pink Tee ', color: 'pink', warmth: 'light', tags: ['cute'], subcategories: ['Work'], image: 'data:image/png;base64,AAAA' },
      { category: 'top' },
      { id: 'x' },
      null,
      'nope',
    ]);
    expect(cleaned).toEqual([{ id: 't1', name: 'Pink Tee', category: 'top', color: 'pink', warmth: 'light', tags: ['cute'], subcategories: ['Work'] }]);
  });

  it('drops items whose id is over 100 characters', () => {
    const cleaned = cleanCloset([
      { id: 'a'.repeat(101), category: 'top' },
      { id: 'b'.repeat(100), category: 'top' },
    ]);
    expect(cleaned.map((c) => c.id)).toEqual(['b'.repeat(100)]);
  });

  it('clips category to 40 characters', () => {
    expect(cleanCloset([{ id: 't1', category: 'c'.repeat(60) }])[0].category).toBe('c'.repeat(40));
  });

  it('caps the closet at 300 items', () => {
    const big = Array.from({ length: 301 }, (_, i) => ({ id: `t${i}`, category: 'top' }));
    expect(cleanCloset(big)).toHaveLength(300);
  });
});

describe('cleanCloset limits', () => {
  // Shaped like what the app saves: a uuid id, a short name, a color, a warmth and a few tags.
  const realistic = (i: number) => ({
    id: `item-${crypto.randomUUID()}`,
    name: `Vintage Pink Cardigan ${i}`,
    category: 'top',
    color: 'dusty rose',
    warmth: 'medium',
    tags: ['cozy', 'y2k', 'spring', 'soft'],
    subcategories: ['Work', 'Going out'],
  });

  it('leaves a realistic 300-item closet unchanged and well under the cap', () => {
    const real = Array.from({ length: 300 }, (_, i) => realistic(i));
    const cleaned = cleanCloset(real);
    expect(cleaned).toEqual(real);
    expect(JSON.stringify(cleaned).length).toBeLessThan(100_000 / 1.3);
  });

  it('strips control and invisible characters from text fields', () => {
    const [cleaned] = cleanCloset([
      { id: 't1', category: 'to\u0001p', name: 'Pink\u0000\u0001\nTee\u200b\u202e', color: 're\td', warmth: 'li\u0007ght', tags: ['a\u0001b'], subcategories: ['W\u0001ork'] },
    ]);
    expect(cleaned).toEqual({ id: 't1', name: 'Pink Tee', category: 'top', color: 're d', warmth: 'light', tags: ['ab'], subcategories: ['Work'] });
  });

  it('keeps zero-width joiners and non-joiners in names', () => {
    const [emoji, persian] = cleanCloset([
      { id: 't1', category: 'top', name: '👩\u200D💻 top' },
      { id: 't2', category: 'top', name: 'می\u200Cخواهم' },
    ]);
    expect(emoji.name).toBe('👩\u200D💻 top');
    expect(persian.name).toBe('می\u200Cخواهم');
  });

  it('still strips other format characters next to a joiner', () => {
    const [cleaned] = cleanCloset([{ id: 't1', category: 'top', name: '👩\u200D\u200B💻\u202E\u0001 top' }]);
    expect(cleaned.name).toBe('👩\u200D💻 top');
  });

  it('drops items whose id has control characters', () => {
    const cleaned = cleanCloset([{ id: 'a\u0001b', category: 'top' }, { id: 'a\u200bb', category: 'top' }, { id: 'ok', category: 'top' }]);
    expect(cleaned.map((c) => c.id)).toEqual(['ok']);
  });

  it('keeps a max-size padded closet under the wardrobe cap, in order', () => {
    const pad = (n: number) => '\u0001'.repeat(n) + 'z'.repeat(n);
    const big = Array.from({ length: 300 }, (_, i) => ({
      id: `${i}`.padEnd(100, 'i'), category: pad(40), name: pad(80), color: pad(40), warmth: pad(20), tags: Array(10).fill(pad(40)), subcategories: Array(10).fill(pad(30)),
    }));
    const cleaned = cleanCloset(big);
    expect(JSON.stringify(cleaned).length).toBeLessThanOrEqual(100_000);
    expect(cleaned.length).toBeLessThan(300);
    expect(cleaned.map((c) => c.id)).toEqual(big.slice(0, cleaned.length).map((c) => c.id));
  });
});

describe('buildPrompt cleaning', () => {
  it('strips control characters from the request, occasion and avoid entries', () => {
    const prompt = buildPrompt({ closet: [], request: 'cute\u0001\u0001 day', occasion: 'br\u0000unch', avoid: [['t\u0001 1']] });
    expect(prompt).not.toMatch(/[\u0000-\u0008]/);
    expect(prompt).toContain('cute day');
    expect(prompt).toContain('brunch');
  });
});

describe('validateRecommendation', () => {
  it('keeps a complete outfit from the closet', () => {
    const result = validateRecommendation(
      { mode: 'separates', top: 't1', bottom: 'b1', shoes: 's1', accessories: [], explanation: 'Cute!', meetsRequest: true },
      closet,
    );
    expect(result).toMatchObject({
      mode: 'separates',
      top: 't1',
      bottom: 'b1',
      dress: null,
      shoes: 's1',
      selectedItemIds: ['t1', 'b1', 's1'],
      limitations: [],
      meetsRequest: true,
      stylistComment: 'Cute!',
    });
  });

  it('drops made-up ids and ids in the wrong slot, and says so', () => {
    const result = validateRecommendation(
      { mode: 'separates', top: 't1', bottom: 'd1', shoes: 'ghost', accessories: [], meetsRequest: true },
      closet,
    );
    expect(result).toMatchObject({ top: 't1', bottom: null, shoes: null, selectedItemIds: ['t1'], meetsRequest: false });
    expect(result.limitations).toEqual(["Darling mentioned a piece that isn't in your closet, so it was left out."]);
  });

  it('ignores the slots of the mode it did not choose', () => {
    const result = validateRecommendation(
      { mode: 'dress', dress: 'd1', shoes: 's1', top: 't1', accessories: [], meetsRequest: true },
      closet,
    );
    expect(result).toMatchObject({ mode: 'dress', top: null, dress: 'd1', shoes: 's1', meetsRequest: true });
  });

  it('keeps at most three accessories', () => {
    const result = validateRecommendation({ mode: 'separates', top: 't1', accessories: ['a1', 'a2', 'a3', 'a4'] }, closet);
    expect(result.accessories).toEqual(['a1', 'a2', 'a3']);
  });

  it('explains when nothing in the closet works', () => {
    const result = validateRecommendation({}, closet);
    expect(result.selectedItemIds).toEqual([]);
    expect(result.limitations).toEqual(["Darling couldn't find pieces in your closet that work for this request."]);
    expect(result.meetsRequest).toBe(false);
  });
});

describe('buildPrompt', () => {
  it('includes the request, the date, the forecast and the wardrobe', () => {
    const prompt = buildPrompt({
      closet: [item('t1', 'top')],
      request: 'Brunch with friends',
      today: '2026-12-20',
      forecast: { date: '2026-12-24', high: 71.6, low: 50.2, rainChance: 30 },
    });
    expect(prompt).toContain('"""Brunch with friends"""');
    expect(prompt).toContain("Today's date: 2026-12-20.");
    expect(prompt).toContain('Forecast for 2026-12-24: high 72°F, low 50°F, 30% chance of rain.');
    expect(prompt).toContain(JSON.stringify([item('t1', 'top')]));
  });

  it('tells Darling that the subcategories are the owner\'s own labels, and sends their names', () => {
    const closet = [{ ...item('t1', 'top'), subcategories: ['Work'] }];
    const prompt = buildPrompt({ closet, request: 'Class' });
    expect(prompt).toContain('"subcategories":["Work"]');
    expect(prompt).toContain("owner's own labels");
    expect(prompt).toContain('Slot matching still uses "category" only.');
  });

  it('keeps up to 10 subcategory names of 30 characters, and none when they are not a list', () => {
    const names = Array.from({ length: 12 }, (_, i) => `${i}`.padEnd(40, 'n'));
    const [kept] = cleanCloset([{ id: 'a', category: 'top', subcategories: names }]);
    expect(kept.subcategories).toHaveLength(10);
    expect(kept.subcategories[0]).toBe('0'.padEnd(30, 'n'));
    expect(cleanCloset([{ id: 'a', category: 'top', subcategories: 'Work' }])[0].subcategories).toEqual([]);
  });

  it('bounds each avoided combination to 300 characters', () => {
    const prompt = buildPrompt({ closet: [], request: 'Class', avoid: [['Z'.repeat(10000)]] });
    expect(prompt.match(/Z/g)?.length ?? 0).toBeLessThanOrEqual(300);
    expect(prompt).toContain('Combinations already suggested');
  });

  it('tells Darling not to invent a forecast when there is none', () => {
    const prompt = buildPrompt({ closet: [], request: 'Class' });
    expect(prompt).toContain('No forecast was provided. Only use weather the user described or picked; never invent a forecast.');
  });
});
