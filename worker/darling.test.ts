import { describe, expect, it } from 'vitest';
import { buildPrompt, cleanCloset, validateRecommendation } from './darling';
import type { StylistItem } from './darling';

const item = (id: string, category: string): StylistItem => ({ id, name: id, category, color: '', warmth: '', tags: [] });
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
      { id: 't1', category: 'top', name: '  Pink Tee ', color: 'pink', warmth: 'light', tags: ['cute'], image: 'data:image/png;base64,AAAA' },
      { category: 'top' },
      { id: 'x' },
      null,
      'nope',
    ]);
    expect(cleaned).toEqual([{ id: 't1', name: 'Pink Tee', category: 'top', color: 'pink', warmth: 'light', tags: ['cute'] }]);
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
