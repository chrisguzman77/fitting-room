import { describe, expect, it } from 'vitest';
import { pickOutfit } from './outfitPicker';
import type { ClosetItem } from './outfitPicker';

const top = (id: string, warmth: string | null, tags: string[] = []): ClosetItem => ({ id, category: 'top', warmth, tags });

describe('pickOutfit', () => {
  it('prefers pieces whose fabric weight suits the weather', () => {
    const closet = [top('warm-top', 'warm'), top('light-top', 'light')];
    expect(pickOutfit(closet, undefined, 'hot').top?.id).toBe('light-top');
  });

  it('treats a piece with no fabric weight as fitting any weather', () => {
    const closet = [top('light-top', 'light'), top('any-top', null)];
    expect(pickOutfit(closet, undefined, 'cold').top?.id).toBe('any-top');
  });

  it('falls back to every piece when none suits the weather', () => {
    expect(pickOutfit([top('light-top', 'light')], undefined, 'cold').top?.id).toBe('light-top');
  });

  it('prefers pieces tagged with the chosen aesthetic, ignoring its case', () => {
    const closet = [top('plain', 'medium'), top('y2k-top', 'medium', ['y2k'])];
    expect(pickOutfit(closet, 'Y2K', 'mild').top?.id).toBe('y2k-top');
  });

  it('builds a dress outfit when asked, leaving top and bottom empty', () => {
    const closet: ClosetItem[] = [
      top('t1', 'light'),
      { id: 'd1', category: 'dress', warmth: 'light' },
      { id: 's1', category: 'shoes', warmth: null },
    ];
    expect(pickOutfit(closet, undefined, undefined, 'dress')).toMatchObject({
      type: 'dress',
      top: null,
      bottom: null,
      dress: { id: 'd1' },
      shoes: { id: 's1' },
    });
  });

  it('chooses a dress outfit by itself when the closet only has dresses', () => {
    expect(pickOutfit([{ id: 'd1', category: 'dress' }]).type).toBe('dress');
  });

  it('chooses separates by default and leaves missing slots empty', () => {
    expect(pickOutfit([top('t1', 'light')])).toEqual({
      type: 'separates',
      top: top('t1', 'light'),
      bottom: null,
      dress: null,
      shoes: null,
    });
  });
});
