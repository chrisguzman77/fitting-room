import { afterEach, describe, expect, it, vi } from 'vitest';
import { askDarling } from './stylist';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => vi.unstubAllGlobals());

describe('askDarling', () => {
  it("sends each piece with its subcategories' names, and never its photo", async () => {
    const fetchMock = vi.fn(async () => json({ mode: 'separates', top: 'item-1' }));
    vi.stubGlobal('fetch', fetchMock);
    const subcategories = [
      { id: 'subcat-work', category: 'top', name: 'Work' },
      { id: 'subcat-party', category: 'dress', name: 'Going out' },
      { id: 'subcat-black', category: 'top', name: 'Black' },
    ];
    const closet = [
      {
        id: 'item-1',
        name: 'Blazer',
        category: 'top',
        color: 'black',
        warmth: 'medium',
        tags: [],
        image: 'data:image/png;base64,BIG',
        // Listed out of order, with an id that is gone and one from another category.
        subcategories: ['subcat-black', 'subcat-gone', 'subcat-party', 'subcat-work'],
      },
      // An old piece without the list.
      { id: 'item-2', name: 'Jeans', category: 'bottom', color: 'blue', warmth: 'medium', tags: ['denim'], image: 'data:image/png;base64,BIG' },
    ];

    const result = await askDarling({ closet, subcategories, request: 'Something from my Work tops' });

    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/recommend-outfit');
    const sent = JSON.parse(init.body);
    expect(sent.request).toBe('Something from my Work tops');
    expect(sent.closet).toEqual([
      { id: 'item-1', name: 'Blazer', category: 'top', color: 'black', warmth: 'medium', tags: [], subcategories: ['Work', 'Black'] },
      { id: 'item-2', name: 'Jeans', category: 'bottom', color: 'blue', warmth: 'medium', tags: ['denim'], subcategories: [] },
    ]);
    expect(result.outfit.top).toBe('item-1');
  });
});
