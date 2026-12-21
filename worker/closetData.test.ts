import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanItem, cleanLook, cleanPlan, cleanSubcategory, isId } from './closetData';

const NOW = Date.UTC(2026, 11, 20, 12);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('isId', () => {
  it.each(['item-1', 'look-9f1c.2', 'a:b_c', 'x'.repeat(100)])('accepts %s', (id) => {
    expect(isId(id)).toBe(true);
  });

  it.each([['empty', ''], ['too long', 'x'.repeat(101)], ['a slash', 'a/b'], ['a space', 'a b'], ['a number', 7], ['null', null]])(
    'refuses %s',
    (_name, id) => {
      expect(isId(id)).toBe(false);
    },
  );
});

describe('cleanSubcategory', () => {
  it('keeps id, category and name, and drops the rest', () => {
    expect(cleanSubcategory({ id: 'sub-1', category: 'top', name: 'Work', extra: 1 })).toEqual({ id: 'sub-1', category: 'top', name: 'Work' });
  });

  it('clips and tidies the name to 30 characters', () => {
    expect(cleanSubcategory({ id: 'sub-1', category: 'shoes', name: `  Going \n  out${'x'.repeat(40)}` })?.name).toBe(`Going outxxxxxxxxxxxxxxxxxxxxx`);
  });

  it.each(['top', 'bottom', 'dress', 'shoes'])('accepts the %s category', (category) => {
    expect(cleanSubcategory({ id: 'sub-1', category, name: 'A' })).not.toBeNull();
  });

  it.each([
    ['not an object', 'x'],
    ['an array', []],
    ['a bad id', { id: 'a/b', category: 'top', name: 'A' }],
    ['no id', { category: 'top', name: 'A' }],
    ['accessories', { id: 'sub-1', category: 'accessory', name: 'A' }],
    ['an unknown category', { id: 'sub-1', category: 'hats', name: 'A' }],
    ['an empty name', { id: 'sub-1', category: 'top', name: '' }],
    ['a blank name', { id: 'sub-1', category: 'top', name: ' \u200B ' }],
    ['a name that is not text', { id: 'sub-1', category: 'top', name: 5 }],
  ])('refuses %s', (_name, raw) => {
    expect(cleanSubcategory(raw)).toBeNull();
  });
});

describe('cleanItem', () => {
  const item = { id: 'item-1', name: 'Pink Tee', category: 'top', color: 'pink', warmth: 'light', tags: ['comfy'], subcategories: [] };

  it('keeps the known fields and drops the rest, photos included', () => {
    expect(cleanItem({ ...item, image: 'data:image/png;base64,AAAA', extra: 1 })).toEqual(item);
  });

  it('fills in what older items may not have', () => {
    expect(cleanItem({ id: 'item-1', category: 'shoes' })).toEqual({
      id: 'item-1',
      name: '',
      category: 'shoes',
      color: '',
      warmth: null,
      tags: [],
      subcategories: [],
    });
  });

  it('keeps valid subcategory ids once each, up to 10', () => {
    const ids = ['a', 'b', 'a', 'bad/id', 5, ...Array.from({ length: 12 }, (_, i) => `s${i}`)];
    expect(cleanItem({ ...item, subcategories: ids })?.subcategories).toEqual(['a', 'b', ...Array.from({ length: 8 }, (_, i) => `s${i}`)]);
  });

  it('treats subcategories that are not a list as none', () => {
    expect(cleanItem({ ...item, subcategories: 'work' })?.subcategories).toEqual([]);
  });

  it('keeps a photoVersion only when it is a positive safe integer', () => {
    expect(cleanItem({ ...item, photoVersion: 1766318400000 })?.photoVersion).toBe(1766318400000);
    for (const bad of [0, -1, 1.5, '5', Number.MAX_SAFE_INTEGER + 1, NaN, null]) {
      expect(cleanItem({ ...item, photoVersion: bad })).not.toHaveProperty('photoVersion');
    }
  });

  it('clips text instead of refusing it', () => {
    const cleaned = cleanItem({ ...item, name: `  ${'n'.repeat(90)}\u200B `, color: 'c'.repeat(50) });
    expect(cleaned?.name).toBe('n'.repeat(80));
    expect(cleaned?.color).toBe('c'.repeat(40));
  });

  it('keeps up to 10 tags of up to 30 characters, without blank ones', () => {
    const tags = ['  ', 't'.repeat(40), ...Array.from({ length: 12 }, (_, i) => `tag${i}`)];
    expect(cleanItem({ ...item, tags })?.tags).toEqual(['t'.repeat(30), ...Array.from({ length: 9 }, (_, i) => `tag${i}`)]);
  });

  it('keeps backgroundRemoved and cropped only when present', () => {
    expect(cleanItem({ ...item, backgroundRemoved: false, cropped: true })).toEqual({ ...item, backgroundRemoved: false, cropped: true });
    expect(cleanItem(item)).not.toHaveProperty('backgroundRemoved');
    expect(cleanItem(item)).not.toHaveProperty('cropped');
  });

  // A bad optional field never blocks moving a closet in: it is cleaned or left out instead.
  it.each([
    ['an unknown warmth', { warmth: 'hot' }, { warmth: null }],
    ['a name that is not text', { name: 5 }, { name: '' }],
    ['a color that is not text', { color: {} }, { color: '' }],
    ['tags typed as text, as an old closet screen saved them', { tags: 'comfy' }, { tags: [] }],
    ['a tag that is not text', { tags: [1, 'comfy'] }, { tags: ['comfy'] }],
  ])('cleans %s', (_name, change, cleaned) => {
    expect(cleanItem({ ...item, ...change })).toEqual({ ...item, ...cleaned });
  });

  it('leaves out a backgroundRemoved or cropped that is not true or false', () => {
    expect(cleanItem({ ...item, backgroundRemoved: 'no', cropped: 1 })).toEqual(item);
  });

  it.each([
    ['not an object', 'item'],
    ['an array', [item]],
    ['no id', { ...item, id: undefined }],
    ['a bad id', { ...item, id: 'a/b' }],
    ['no category', { ...item, category: undefined }],
    ['an unknown category', { ...item, category: 'hat' }],
  ])('refuses %s', (_name, raw) => {
    expect(cleanItem(raw)).toBeNull();
  });
});

describe('cleanLook', () => {
  const outfit = { type: 'separates', top: 't1', bottom: 'b1', dress: null, shoes: 's1', accessories: ['a1'] };
  const look = { id: 'look-1', itemIds: outfit, aesthetic: 'Cozy', weather: 'cold', savedAt: '2026-12-01T10:00:00.000Z' };

  it('keeps a whole look', () => {
    const full = { ...look, name: 'Brunch', darling: { request: 'brunch', explanation: 'Cute!' } };
    expect(cleanLook({ ...full, extra: true })).toEqual(full);
  });

  it('clips its text', () => {
    const cleaned = cleanLook({
      ...look,
      aesthetic: 'a'.repeat(90),
      weather: 'w'.repeat(50),
      name: 'n'.repeat(50),
      darling: { request: 'r'.repeat(700), explanation: 'e'.repeat(3100), extra: 1 },
    });
    expect(cleaned).toMatchObject({ aesthetic: 'a'.repeat(80), weather: 'w'.repeat(40), name: 'n'.repeat(40) });
    expect(cleaned?.darling).toEqual({ request: 'r'.repeat(600), explanation: 'e'.repeat(3000) });
  });

  it('leaves out a missing name and Darling note', () => {
    const cleaned = cleanLook(look);
    expect(cleaned).not.toHaveProperty('name');
    expect(cleaned).not.toHaveProperty('darling');
  });

  it.each([
    ['missing', undefined],
    ['not a date', 'yesterday'],
    ['too long', `2026-12-01T10:00:00.000Z${' '.repeat(20)}`],
    ['not text', 1764583200000],
  ])('uses now when savedAt is %s', (_name, savedAt) => {
    expect(cleanLook({ ...look, savedAt })?.savedAt).toBe(new Date(NOW).toISOString());
  });

  it('reads an outfit saved before dresses existed as separates', () => {
    expect(cleanLook({ ...look, itemIds: { top: 't1', bottom: 'b1', shoes: 's1' } })?.itemIds).toEqual({
      type: 'separates',
      top: 't1',
      bottom: 'b1',
      dress: null,
      shoes: 's1',
      accessories: [],
    });
  });

  it('leaves out a name or Darling note it cannot read', () => {
    expect(cleanLook({ ...look, name: ['x'], darling: 'hi' })).toEqual(look);
  });

  it('reads an outfit that is not an object as an empty one', () => {
    expect(cleanLook({ ...look, itemIds: 'outfit' })?.itemIds).toEqual({
      type: 'separates',
      top: null,
      bottom: null,
      dress: null,
      shoes: null,
      accessories: [],
    });
  });

  it.each([
    ['not an object', null],
    ['no id', { ...look, id: '' }],
  ])('refuses %s', (_name, raw) => {
    expect(cleanLook(raw)).toBeNull();
  });
});

describe('outfits in looks and plans', () => {
  const plan = { id: 'plan-1', date: '2026-12-24', occasion: '', notes: '' };
  const outfitOf = (outfit: unknown) => cleanPlan({ ...plan, outfit })?.outfit;

  it('keeps only the slots of the outfit type', () => {
    expect(outfitOf({ type: 'dress', top: 't1', bottom: 'b1', dress: 'd1', shoes: 's1' })).toEqual({
      type: 'dress',
      top: null,
      bottom: null,
      dress: 'd1',
      shoes: 's1',
      accessories: [],
    });
  });

  it('treats a typeless outfit with a dress as a dress', () => {
    expect(outfitOf({ dress: 'd1' })?.type).toBe('dress');
  });

  it('turns empty slots into null and an empty outfit into empty separates', () => {
    expect(outfitOf({ type: 'separates', top: '', bottom: null })).toEqual({
      type: 'separates',
      top: null,
      bottom: null,
      dress: null,
      shoes: null,
      accessories: [],
    });
    expect(outfitOf(undefined)).toEqual({ type: 'separates', top: null, bottom: null, dress: null, shoes: null, accessories: [] });
  });

  it('keeps up to 10 different accessories', () => {
    const accessories = ['a1', 'a1', '', ...Array.from({ length: 12 }, (_, i) => `x${i}`)];
    expect(outfitOf({ accessories })?.accessories).toEqual(['a1', ...Array.from({ length: 9 }, (_, i) => `x${i}`)]);
  });

  it.each([
    ['an unknown type as separates', { type: 'jumpsuit', top: 't1' }, { top: 't1' }],
    ['a slot id that is not an id as empty', { top: 'a/b' }, {}],
    ['a slot id that is a number as empty', { shoes: 7 }, {}],
    ['accessories that are not a list as none', { accessories: 'a1' }, {}],
    ['only the accessories that are ids', { accessories: ['a 1', 'a1', 3] }, { accessories: ['a1'] }],
  ])('reads %s', (_name, outfit, expected) => {
    expect(outfitOf(outfit)).toEqual({
      type: 'separates',
      top: null,
      bottom: null,
      dress: null,
      shoes: null,
      accessories: [],
      ...expected,
    });
  });
});

describe('cleanPlan', () => {
  const outfit = { type: 'separates', top: 't1', bottom: 'b1', dress: null, shoes: 's1', accessories: [] };
  const plan = {
    id: 'plan-1',
    date: '2026-12-24',
    occasion: 'Party',
    notes: 'Bring a coat',
    outfit,
    lookId: 'look-1',
    createdAt: '2026-12-20T09:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
  };

  it('keeps a whole plan', () => {
    expect(cleanPlan({ ...plan, extra: 1 })).toEqual(plan);
  });

  it('clips occasion and notes', () => {
    expect(cleanPlan({ ...plan, occasion: 'o'.repeat(90), notes: 'n'.repeat(310) })).toMatchObject({
      occasion: 'o'.repeat(80),
      notes: 'n'.repeat(300),
    });
  });

  it.each([
    ['a missing look', undefined],
    ['a look id that is not an id', 'look 1'],
  ])('leaves out %s', (_name, lookId) => {
    expect(cleanPlan({ ...plan, lookId })).not.toHaveProperty('lookId');
  });

  it('leaves out unreadable times', () => {
    const cleaned = cleanPlan({ ...plan, createdAt: 'soon', updatedAt: 5 });
    expect(cleaned).not.toHaveProperty('createdAt');
    expect(cleaned).not.toHaveProperty('updatedAt');
  });

  it('reads notes that are not text as empty', () => {
    expect(cleanPlan({ ...plan, notes: {} })?.notes).toBe('');
  });

  it.each([
    ['not an object', 'plan'],
    ['no id', { ...plan, id: undefined }],
    ['no date', { ...plan, date: undefined }],
    ['a made-up date', { ...plan, date: '2026-02-31' }],
    ['a date with a time', { ...plan, date: '2026-12-24T00:00' }],
    ['a date in another format', { ...plan, date: '12/24/2026' }],
  ])('refuses %s', (_name, raw) => {
    expect(cleanPlan(raw)).toBeNull();
  });
});
