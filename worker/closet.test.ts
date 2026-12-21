import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { app } from './index';
import { addSignedInUser, rateLimiter, SAME_ORIGIN, SIGNED_IN, TEST_USER, testEnv, type TestEnv } from './test-helpers';

const NOW = Date.UTC(2026, 11, 20, 12);
const MB = 1024 * 1024;
const FULL = 'Your closet is full. Remove something to add more.';
const ME = { ...SIGNED_IN, ...SAME_ORIGIN };
const BEA = { Cookie: 'session=bea-token', ...SAME_ORIGIN };

// The first bytes of each kind of photo, which is all the Worker looks at.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const WEBP = new TextEncoder().encode('RIFF\u0010\u0000\u0000\u0000WEBPVP8 ');
const GIF = new TextEncoder().encode('GIF89a123456');

const ITEM = { id: 'item-1', name: 'Pink Tee', category: 'top', color: 'pink', warmth: 'light', tags: [], subcategories: [] };
const OUTFIT = { type: 'separates', top: 'item-1', bottom: null, dress: null, shoes: null, accessories: [] };
const LOOK = { id: 'look-1', itemIds: OUTFIT, aesthetic: 'Cozy', weather: 'cold', savedAt: '2026-12-01T10:00:00.000Z' };
const PLAN = { id: 'plan-1', date: '2026-12-24', occasion: 'Party', notes: '', outfit: OUTFIT, createdAt: '2026-12-20T09:00:00.000Z' };

type Json = Record<string, unknown>;

function photoOf(bytes: Uint8Array, size = bytes.length): Uint8Array {
  const photo = new Uint8Array(size);
  photo.set(bytes);
  return photo;
}

function itemForm(item: unknown, photo: Uint8Array | null = PNG, clientType = 'image/png'): FormData {
  const form = new FormData();
  form.set('item', typeof item === 'string' ? item : JSON.stringify(item));
  if (photo) form.set('photo', new File([photo], 'photo', { type: clientType }));
  return form;
}

const postItem = (env: TestEnv, item: unknown = ITEM, photo?: Uint8Array | null, headers: Json = ME) =>
  app.request('/api/items', { method: 'POST', headers: headers as HeadersInit, body: itemForm(item, photo) }, env);
const sendJson = (env: TestEnv, method: string, path: string, body: unknown, headers: Json = ME) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json', ...headers } as HeadersInit, body: JSON.stringify(body) }, env);
const get = (env: TestEnv, path: string, headers: Json = ME) => app.request(path, { headers: headers as HeadersInit }, env);
const remove = (env: TestEnv, path: string, headers: Json = ME) =>
  app.request(path, { method: 'DELETE', headers: headers as HeadersInit }, env);

const rows = (env: TestEnv, sql: string, ...params: string[]) => env.DB.sqlite.prepare(sql).all(...params);
const closetOf = async (env: TestEnv, headers: Json = ME) =>
  (await (await get(env, '/api/closet', headers)).json()) as { items: Json[]; looks: Json[]; plans: Json[]; subcategories: Json[] };

// Rows (and photos) saved straight into the test database, for caps and bulk deletes.
function seed(env: TestEnv, table: 'items' | 'looks' | 'plans' | 'subcategories', count: number, userId = TEST_USER.id) {
  const insert = env.DB.sqlite.prepare(`INSERT INTO ${table} (user_id, id, data, created_at) VALUES (?, ?, ?, ?)`);
  for (let i = 0; i < count; i++) {
    insert.run(userId, `seed-${i}`, JSON.stringify({ id: `seed-${i}` }), NOW);
    if (table === 'items') env.PHOTOS.entries.set(`photo/${userId}/seed-${i}`, { value: PNG, metadata: { type: 'image/png' } });
  }
}

function trash(env: TestEnv, count: number) {
  for (let i = 0; i < count; i++) {
    const key = `photo/gone/item-${i}`;
    env.DB.sqlite.prepare('INSERT INTO photo_trash (key, added_at) VALUES (?, ?)').run(key, NOW + i);
    env.PHOTOS.entries.set(key, { value: PNG, metadata: { type: 'image/png' } });
  }
}

function withBea(env = testEnv()) {
  addSignedInUser(env.DB, { id: 'user-bea', name: 'Bea' }, 'bea-token');
  return env;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('GET /api/closet', () => {
  it('starts empty', async () => {
    const res = await get(testEnv(), '/api/closet');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], looks: [], plans: [], subcategories: [] });
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('lists clothes without photos, plus looks and plans', async () => {
    const env = testEnv();
    await postItem(env, { ...ITEM, image: 'data:image/png;base64,AAAA' });
    await sendJson(env, 'POST', '/api/looks', LOOK);
    await sendJson(env, 'POST', '/api/plans', PLAN);
    expect(await closetOf(env)).toEqual({ items: [ITEM], looks: [LOOK], plans: [PLAN], subcategories: [] });
  });

  it('has four lists, subcategories included', async () => {
    const env = testEnv();
    await sendJson(env, 'POST', '/api/subcategories', { id: 'sub-1', category: 'top', name: 'Work' });
    const res = await get(env, '/api/closet');
    expect(Object.keys((await res.json()) as object)).toEqual(['items', 'looks', 'plans', 'subcategories']);
  });

  it('lists each kind in the order it was added', async () => {
    const env = testEnv();
    vi.setSystemTime(NOW + 1000);
    await postItem(env, { ...ITEM, id: 'later' });
    vi.setSystemTime(NOW);
    await postItem(env, { ...ITEM, id: 'earlier' });
    await postItem(env, { ...ITEM, id: 'same-time' });
    expect((await closetOf(env)).items.map((item) => item.id)).toEqual(['earlier', 'same-time', 'later']);
  });
});

describe('POST /api/items', () => {
  it('saves the cleaned piece and its photo', async () => {
    const env = testEnv();
    const res = await postItem(env, { ...ITEM, name: ' Pink Tee ', image: 'x' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ item: ITEM });
    expect(rows(env, 'SELECT user_id, id, data, created_at FROM items')).toEqual([
      { user_id: TEST_USER.id, id: 'item-1', data: JSON.stringify(ITEM), created_at: NOW },
    ]);
    expect(env.PHOTOS.entries.get('photo/user-test/item-1')).toEqual({ value: PNG, metadata: { type: 'image/png' } });
  });

  it.each([
    ['PNG', PNG, 'image/png'],
    ['WebP', WEBP, 'image/webp'],
    ['JPEG', JPEG, 'image/jpeg'],
  ])('tells a %s photo from its bytes, not from what the client says', async (_name, bytes, type) => {
    const env = testEnv();
    const body = itemForm(ITEM, bytes, 'image/gif');
    const res = await app.request('/api/items', { method: 'POST', headers: ME, body }, env);
    expect(res.status).toBe(201);
    expect(env.PHOTOS.entries.get('photo/user-test/item-1')?.metadata).toEqual({ type });
  });

  it.each([
    ['a GIF called a PNG', ITEM, GIF],
    ['no photo', ITEM, null],
    ['an empty photo', ITEM, new Uint8Array()],
    ['item text that is not JSON', '{oops', PNG],
    ['a piece with no category', { ...ITEM, category: undefined }, PNG],
  ])('refuses %s and saves nothing', async (_name, item, photo) => {
    const env = testEnv();
    const res = await postItem(env, item, photo);
    expect(res.status).toBe(400);
    expect(((await res.json()) as Json).error).toEqual(expect.any(String));
    expect(rows(env, 'SELECT id FROM items')).toEqual([]);
    expect(env.PHOTOS.entries.size).toBe(0);
  });

  it('refuses a JSON body', async () => {
    expect((await sendJson(testEnv(), 'POST', '/api/items', ITEM)).status).toBe(400);
  });

  it('takes a photo of up to 3 MB, more than other requests may send', async () => {
    const env = testEnv();
    expect((await postItem(env, ITEM, photoOf(PNG, 3 * MB))).status).toBe(201);
  });

  it('refuses a photo over 3 MB', async () => {
    const env = testEnv();
    const res = await postItem(env, ITEM, photoOf(PNG, 3 * MB + 1));
    expect(res.status).toBe(413);
    expect(env.PHOTOS.entries.size).toBe(0);
  });

  it('refuses a body over 4 MB before reading it', async () => {
    const res = await postItem(testEnv(), ITEM, photoOf(PNG, 4 * MB + 1));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'That upload is too large.', retryable: false });
  });

  it('answers a piece sent again with the saved one and leaves its photo alone', async () => {
    const env = testEnv();
    await postItem(env);
    const res = await postItem(env, { ...ITEM, name: 'Renamed' }, JPEG);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ item: ITEM });
    expect(env.PHOTOS.entries.get('photo/user-test/item-1')).toEqual({ value: PNG, metadata: { type: 'image/png' } });
  });

  it('answers 503 and saves nothing when KV could not store the photo', async () => {
    const env = testEnv();
    env.PHOTOS.put = async () => Promise.reject(new Error('KV put failed: 429 Too Many Requests'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await postItem(env);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Couldn't save the photo right now. Please try again later.", retryable: true });
    expect(rows(env, 'SELECT id FROM items')).toEqual([]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('deletes the photo again when the row could not be saved', async () => {
    const env = testEnv();
    const prepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql: string) =>
      sql.startsWith('INSERT INTO items')
        ? ({ bind: () => ({ run: async () => Promise.reject(new Error('db down')) }) } as unknown as D1PreparedStatement)
        : prepare(sql);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await postItem(env);

    expect(res.status).toBe(500);
    expect(env.PHOTOS.entries.size).toBe(0);
  });

  it('keeps the photo when the same piece was saved by another request meanwhile', async () => {
    const env = testEnv();
    const put = env.PHOTOS.put.bind(env.PHOTOS);
    env.PHOTOS.put = (async (...args: Parameters<KVNamespace['put']>) => {
      await put(...args);
      env.DB.sqlite
        .prepare('INSERT INTO items (user_id, id, data, created_at) VALUES (?, ?, ?, ?)')
        .run(TEST_USER.id, ITEM.id, JSON.stringify(ITEM), NOW);
    }) as KVNamespace['put'];

    const res = await postItem(env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ item: ITEM });
    expect(env.PHOTOS.entries.has('photo/user-test/item-1')).toBe(true);
  });

  it('refuses a new piece when the closet is full, but still answers one sent again', async () => {
    const env = testEnv();
    seed(env, 'items', 1000);
    const res = await postItem(env);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: FULL });
    expect(env.PHOTOS.entries.has('photo/user-test/item-1')).toBe(false);
    expect((await postItem(env, { ...ITEM, id: 'seed-0' })).status).toBe(200);
  });
});

describe('GET /api/items/:id/photo', () => {
  it('returns the photo with its type', async () => {
    const env = testEnv();
    await postItem(env, ITEM, WEBP);
    const res = await get(env, '/api/items/item-1/photo');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/webp');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(WEBP);
  });

  it.each(['/api/items/item-9/photo', '/api/items/a%2Fb/photo'])('answers 404 for %s', async (path) => {
    expect((await get(testEnv(), path)).status).toBe(404);
  });
});

describe('DELETE /api/items/:id', () => {
  it('deletes the piece and its photo, and is fine when it is already gone', async () => {
    const env = testEnv();
    await postItem(env);
    for (let i = 0; i < 2; i++) {
      const res = await remove(env, '/api/items/item-1');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(rows(env, 'SELECT id FROM items')).toEqual([]);
    expect(env.PHOTOS.entries.size).toBe(0);
  });

  it('puts the photo in the trash when KV could not delete it', async () => {
    const env = testEnv();
    await postItem(env);
    env.PHOTOS.delete = async () => Promise.reject(new Error('kv down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await remove(env, '/api/items/item-1');

    expect(res.status).toBe(200);
    expect(rows(env, 'SELECT id FROM items')).toEqual([]);
    expect(rows(env, 'SELECT key, added_at FROM photo_trash')).toEqual([{ key: 'photo/user-test/item-1', added_at: NOW }]);
  });
});

describe('looks', () => {
  it('saves a look, answers it sent again with the saved one, and deletes it', async () => {
    const env = testEnv();
    const created = await sendJson(env, 'POST', '/api/looks', { ...LOOK, extra: 1 });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ look: LOOK });

    const again = await sendJson(env, 'POST', '/api/looks', { ...LOOK, aesthetic: 'Other' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ look: LOOK });

    expect(await (await remove(env, '/api/looks/look-1')).json()).toEqual({ ok: true });
    expect((await closetOf(env)).looks).toEqual([]);
  });

  it('refuses a look that is not valid', async () => {
    expect((await sendJson(testEnv(), 'POST', '/api/looks', { ...LOOK, id: 'a b' })).status).toBe(400);
  });

  it('refuses a new look past 1,000', async () => {
    const env = testEnv();
    seed(env, 'looks', 1000);
    const res = await sendJson(env, 'POST', '/api/looks', LOOK);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: FULL });
  });
});

describe('plans', () => {
  it('saves a plan, answers it sent again with the saved one, and deletes it', async () => {
    const env = testEnv();
    const created = await sendJson(env, 'POST', '/api/plans', PLAN);
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ plan: PLAN });
    expect((await sendJson(env, 'POST', '/api/plans', { ...PLAN, notes: 'changed' })).status).toBe(200);
    expect(await (await remove(env, '/api/plans/plan-1')).json()).toEqual({ ok: true });
    expect((await closetOf(env)).plans).toEqual([]);
  });

  it('refuses a plan without a real date', async () => {
    expect((await sendJson(testEnv(), 'POST', '/api/plans', { ...PLAN, date: '2026-13-01' })).status).toBe(400);
  });

  it('allows 2,000 plans', async () => {
    const env = testEnv();
    seed(env, 'plans', 1999);
    expect((await sendJson(env, 'POST', '/api/plans', PLAN)).status).toBe(201);
    const res = await sendJson(env, 'POST', '/api/plans', { ...PLAN, id: 'plan-2' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: FULL });
  });

  it('changes the date, occasion, notes and outfit, and nothing else', async () => {
    const env = testEnv();
    await sendJson(env, 'POST', '/api/plans', { ...PLAN, lookId: 'look-1' });
    vi.setSystemTime(NOW + 60_000);
    const outfit = { type: 'dress', dress: 'd1' };

    const res = await sendJson(env, 'PATCH', '/api/plans/plan-1', {
      date: '2026-12-25',
      occasion: 'Dinner',
      notes: 'Bring a coat',
      outfit,
      id: 'plan-9',
      lookId: 'look-9',
      createdAt: '2020-01-01T00:00:00.000Z',
    });

    const plan = {
      ...PLAN,
      lookId: 'look-1',
      date: '2026-12-25',
      occasion: 'Dinner',
      notes: 'Bring a coat',
      outfit: { type: 'dress', top: null, bottom: null, dress: 'd1', shoes: null, accessories: [] },
      updatedAt: new Date(NOW + 60_000).toISOString(),
    };
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ plan });
    expect((await closetOf(env)).plans).toEqual([plan]);
  });

  it('answers 404 for a plan that is not there', async () => {
    const res = await sendJson(testEnv(), 'PATCH', '/api/plans/plan-9', { notes: 'x' });
    expect(res.status).toBe(404);
  });

  it('refuses a change to a date that is not real', async () => {
    const env = testEnv();
    await sendJson(env, 'POST', '/api/plans', PLAN);
    expect((await sendJson(env, 'PATCH', '/api/plans/plan-1', { date: '2026-02-30' })).status).toBe(400);
    expect((await closetOf(env)).plans).toEqual([PLAN]);
  });
});

const SUB = { id: 'sub-1', category: 'top', name: 'Work' };
const postSub = (env: TestEnv, sub: unknown = SUB, headers: Json = ME) => sendJson(env, 'POST', '/api/subcategories', sub, headers);
const patchSub = (env: TestEnv, id: string, body: unknown, headers: Json = ME) =>
  sendJson(env, 'PATCH', `/api/subcategories/${id}`, body, headers);
const patchItem = (env: TestEnv, changes: unknown, photo?: Uint8Array | null, id = 'item-1', headers: Json = ME) =>
  app.request(`/api/items/${id}`, { method: 'PATCH', headers: headers as HeadersInit, body: itemForm(changes, photo ?? null) }, env);
const storedItem = (env: TestEnv, id = 'item-1', userId = TEST_USER.id) =>
  JSON.parse((rows(env, 'SELECT data FROM items WHERE user_id = ? AND id = ?', userId, id)[0] as { data: string }).data);

describe('POST /api/subcategories', () => {
  it('saves a subcategory and lists it in the closet', async () => {
    const env = testEnv();
    const res = await postSub(env, { ...SUB, extra: 1, name: '  Work ' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ subcategory: SUB });
    expect((await closetOf(env)).subcategories).toEqual([SUB]);
  });

  it('lists subcategories in the order they were made', async () => {
    const env = testEnv();
    await postSub(env, { ...SUB, id: 'b', name: 'B' });
    await postSub(env, { ...SUB, id: 'a', name: 'A' });
    expect((await closetOf(env)).subcategories.map((s) => s.id)).toEqual(['b', 'a']);
  });

  it.each([
    ['a bad id', { ...SUB, id: 'a/b' }],
    ['accessories', { ...SUB, category: 'accessory' }],
    ['a blank name', { ...SUB, name: '  ' }],
    ['nothing', {}],
  ])('refuses %s', async (_name, body) => {
    const env = testEnv();
    const res = await postSub(env, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send a valid subcategory.' });
    expect(rows(env, 'SELECT id FROM subcategories')).toEqual([]);
  });

  it('answers a create sent again with the saved one, even with another name', async () => {
    const env = testEnv();
    await postSub(env);
    const res = await postSub(env, { ...SUB, name: 'Other' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subcategory: SUB });
    expect(rows(env, 'SELECT id FROM subcategories')).toHaveLength(1);
  });

  it('refuses a name already used in the category, ignoring case, but allows it in another category', async () => {
    const env = testEnv();
    await postSub(env);
    const res = await postSub(env, { ...SUB, id: 'sub-2', name: 'WORK' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'You already have a subcategory with that name.' });
    expect((await postSub(env, { ...SUB, id: 'sub-3', category: 'bottom' })).status).toBe(201);
  });

  it('compares non-ASCII names ignoring case too', async () => {
    const env = testEnv();
    await postSub(env, { ...SUB, name: 'Été' });
    expect((await postSub(env, { ...SUB, id: 'sub-2', name: 'été' })).status).toBe(409);
  });

  it('allows 20 in a category and turns away the 21st, even with a free name', async () => {
    const env = testEnv();
    for (let i = 0; i < 20; i++) expect((await postSub(env, { ...SUB, id: `s${i}`, name: `N${i}` })).status).toBe(201);
    const res = await postSub(env, { ...SUB, id: 'extra', name: 'Fresh' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'You can have up to 20 subcategories in each category.' });
    expect((await postSub(env, { ...SUB, id: 'extra', category: 'shoes', name: 'Fresh' })).status).toBe(201);
    // A create sent again is still answered at the limit.
    expect((await postSub(env, { ...SUB, id: 's0', name: 'N0' })).status).toBe(200);
  });

  it('answers 200 when another request saved the same id meanwhile', async () => {
    const env = testEnv();
    const prepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith('INSERT INTO subcategories')) return statement;
      env.DB.sqlite
        .prepare('INSERT INTO subcategories (user_id, id, data, created_at) VALUES (?, ?, ?, ?)')
        .run(TEST_USER.id, SUB.id, JSON.stringify(SUB), NOW);
      return statement;
    };
    const res = await postSub(env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subcategory: SUB });
  });
});

describe('PATCH /api/subcategories/:id', () => {
  it('renames the subcategory', async () => {
    const env = testEnv();
    await postSub(env);
    const res = await patchSub(env, 'sub-1', { name: '  Office   wear ', category: 'shoes', id: 'other' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ subcategory: { ...SUB, name: 'Office wear' } });
    expect((await closetOf(env)).subcategories).toEqual([{ ...SUB, name: 'Office wear' }]);
  });

  it('allows the same name in a different case, and the same name again', async () => {
    const env = testEnv();
    await postSub(env);
    expect(((await (await patchSub(env, 'sub-1', { name: 'WORK' })).json()) as Json).subcategory).toEqual({ ...SUB, name: 'WORK' });
    expect((await patchSub(env, 'sub-1', { name: 'WORK' })).status).toBe(200);
  });

  it('answers 404 for a missing subcategory or one that is not a valid id', async () => {
    const env = testEnv();
    for (const id of ['nope', 'a%2Fb']) {
      const res = await patchSub(env, id, { name: 'X' });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found.' });
    }
  });

  it('refuses a blank or missing name', async () => {
    const env = testEnv();
    await postSub(env);
    for (const body of [{ name: ' ' }, {}, { name: 5 }]) {
      const res = await patchSub(env, 'sub-1', body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Please give the subcategory a name.' });
    }
  });

  it("refuses another subcategory's name in the category, ignoring case, but not one from another category", async () => {
    const env = testEnv();
    await postSub(env);
    await postSub(env, { ...SUB, id: 'sub-2', name: 'Été' });
    await postSub(env, { ...SUB, id: 'sub-3', category: 'bottom', name: 'Play' });
    const res = await patchSub(env, 'sub-1', { name: 'été' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'You already have a subcategory with that name.' });
    expect((await patchSub(env, 'sub-1', { name: 'play' })).status).toBe(200);
  });

  it("can't rename another account's subcategory", async () => {
    const env = withBea();
    await postSub(env);
    expect((await patchSub(env, 'sub-1', { name: 'Mine' }, BEA)).status).toBe(404);
    expect((await closetOf(env)).subcategories).toEqual([SUB]);
  });
});

describe('DELETE /api/subcategories/:id', () => {
  it('deletes the subcategory and takes its id out of the pieces, leaving other ids alone', async () => {
    const env = testEnv();
    await postSub(env);
    await postSub(env, { ...SUB, id: 'sub-2', name: 'Going out' });
    await postItem(env, { ...ITEM, subcategories: ['sub-1', 'sub-2'] });
    await postItem(env, { ...ITEM, id: 'item-2', subcategories: ['sub-1'] });
    await postItem(env, { ...ITEM, id: 'item-3', subcategories: ['sub-2'] });

    const res = await remove(env, '/api/subcategories/sub-1');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const closetNow = await closetOf(env);
    expect(closetNow.subcategories.map((s) => s.id)).toEqual(['sub-2']);
    expect(closetNow.items.map((item) => item.subcategories)).toEqual([['sub-2'], [], ['sub-2']]);
  });

  it('stores the new list as a real list, not as text', async () => {
    const env = testEnv();
    await postSub(env);
    await postItem(env, { ...ITEM, subcategories: ['sub-1'] });
    await remove(env, '/api/subcategories/sub-1');
    const { type } = rows(env, "SELECT json_type(data, '$.subcategories') AS type FROM items")[0] as { type: string };
    expect(type).toBe('array');
    expect(storedItem(env).subcategories).toEqual([]);
  });

  it("leaves other accounts' pieces and subcategories alone", async () => {
    const env = withBea();
    await postSub(env);
    await postSub(env, SUB, BEA);
    await postItem(env, { ...ITEM, subcategories: ['sub-1'] });
    await postItem(env, { ...ITEM, subcategories: ['sub-1'] }, PNG, BEA);

    await remove(env, '/api/subcategories/sub-1', BEA);

    expect(storedItem(env, 'item-1', 'user-bea').subcategories).toEqual([]);
    expect(storedItem(env).subcategories).toEqual(['sub-1']);
    expect((await closetOf(env)).subcategories).toEqual([SUB]);
    expect((await closetOf(env, BEA)).subcategories).toEqual([]);
  });

  it('answers ok for a subcategory that is missing or not a valid id', async () => {
    const env = testEnv();
    for (const id of ['nope', 'a%2Fb']) {
      const res = await remove(env, `/api/subcategories/${id}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
  });

  it('makes two D1 calls', async () => {
    const env = testEnv();
    const prepare = vi.spyOn(env.DB, 'prepare');
    const batch = vi.spyOn(env.DB, 'batch');
    await remove(env, '/api/subcategories/sub-1');
    expect(batch).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls.filter(([sql]) => !sql.includes('sessions') && !sql.includes('users'))).toHaveLength(2);
  });
});

describe('items and subcategories', () => {
  it('keeps only the subcategories that exist in the piece\'s category, in the order sent, when adding', async () => {
    const env = testEnv();
    await postSub(env);
    await postSub(env, { ...SUB, id: 'sub-2', name: 'Going out' });
    await postSub(env, { id: 'sub-3', category: 'bottom', name: 'Jeans' });
    const res = await postItem(env, { ...ITEM, subcategories: ['sub-2', 'sub-3', 'ghost', 'sub-1'] });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { item: Json }).item.subcategories).toEqual(['sub-2', 'sub-1']);
    expect(storedItem(env).subcategories).toEqual(['sub-2', 'sub-1']);
  });

  it("can't assign another account's subcategory when adding", async () => {
    const env = withBea();
    await postSub(env, SUB, BEA);
    await postItem(env, { ...ITEM, subcategories: ['sub-1'] });
    expect(storedItem(env).subcategories).toEqual([]);
  });

  it('ignores a photoVersion sent with a new piece', async () => {
    const env = testEnv();
    const res = await postItem(env, { ...ITEM, photoVersion: 123 });
    expect(((await res.json()) as { item: Json }).item).not.toHaveProperty('photoVersion');
    expect(storedItem(env)).not.toHaveProperty('photoVersion');
  });

  it('skips the subcategory query when the piece has none', async () => {
    const env = testEnv();
    const prepare = vi.spyOn(env.DB, 'prepare');
    await postItem(env);
    expect(prepare.mock.calls.some(([sql]) => sql.includes('subcategories'))).toBe(false);
  });

  it('gives a piece saved without subcategories an empty list', async () => {
    const env = testEnv();
    const { subcategories: _omitted, ...old } = ITEM;
    await postItem(env, old);
    expect(storedItem(env).subcategories).toEqual([]);
  });
});

describe('PATCH /api/items/:id', () => {
  async function withItem(extra: Json = {}) {
    const env = withBea();
    await postSub(env);
    await postSub(env, { ...SUB, id: 'sub-2', name: 'Going out' });
    await postSub(env, { id: 'sub-3', category: 'bottom', name: 'Jeans' });
    await postItem(env, { ...ITEM, subcategories: ['sub-1'], ...extra });
    return env;
  }

  it('changes the allowed fields without a photo, ignoring the rest', async () => {
    const env = await withItem();
    const res = await patchItem(env, {
      id: 'other', name: ' Blue Tee ', category: 'top', color: 'blue', warmth: 'warm', tags: ['x'],
      subcategories: ['sub-2', 'sub-1'], photoVersion: 5, backgroundRemoved: false, cropped: true,
    });
    expect(res.status).toBe(200);
    const expected = { ...ITEM, name: 'Blue Tee', color: 'blue', warmth: 'warm', subcategories: ['sub-2', 'sub-1'] };
    expect(await res.json()).toEqual({ item: expected });
    expect(storedItem(env)).toEqual(expected);
    expect(env.PHOTOS.entries.get('photo/user-test/item-1')).toEqual({ value: PNG, metadata: { type: 'image/png' } });
  });

  it('keeps what the changes leave out, including an empty change', async () => {
    const env = await withItem();
    const res = await patchItem(env, {});
    expect(res.status).toBe(200);
    expect(storedItem(env)).toEqual({ ...ITEM, subcategories: ['sub-1'] });
  });

  it('replaces the photo at the same key, sets photoVersion and takes the photo flags', async () => {
    const env = await withItem();
    const res = await patchItem(env, { name: 'New', backgroundRemoved: false, cropped: true, photoVersion: 5 }, JPEG);
    expect(res.status).toBe(200);
    const { item } = (await res.json()) as { item: Json };
    expect(item).toMatchObject({ name: 'New', backgroundRemoved: false, cropped: true, photoVersion: NOW });
    expect(storedItem(env)).toEqual(item);
    expect(env.PHOTOS.entries.get('photo/user-test/item-1')).toEqual({ value: JPEG, metadata: { type: 'image/jpeg' } });
  });

  it('answers 400 when the photo field is text, not a file, changing nothing', async () => {
    const env = await withItem();
    const form = itemForm({ name: 'New' }, null);
    form.set('photo', 'not a file');
    const res = await app.request('/api/items/item-1', { method: 'PATCH', headers: ME as HeadersInit, body: form }, env);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send a PNG, WebP or JPEG photo.' });
    expect(storedItem(env).name).toBe('Pink Tee');
  });

  it('drops the old photo\'s flags when a new photo comes, keeping only the ones sent with it', async () => {
    const env = await withItem({ backgroundRemoved: true, cropped: true });
    await patchItem(env, { cropped: false }, JPEG);
    const stored = storedItem(env);
    expect(stored).not.toHaveProperty('backgroundRemoved');
    expect(stored.cropped).toBe(false);
  });

  it('keeps the old flags when only the details change', async () => {
    const env = await withItem({ backgroundRemoved: true, cropped: true });
    await patchItem(env, { name: 'New' });
    expect(storedItem(env)).toMatchObject({ backgroundRemoved: true, cropped: true });
  });

  it('answers 404 and removes the new photo when the piece was deleted during the edit', async () => {
    const env = await withItem();
    const prepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql: string) => {
      if (sql.startsWith('UPDATE items')) env.DB.sqlite.prepare('DELETE FROM items').run();
      return prepare(sql);
    };
    const res = await patchItem(env, { name: 'New' }, JPEG);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found.' });
    expect(env.PHOTOS.entries.has('photo/user-test/item-1')).toBe(false);
    expect(rows(env, 'SELECT key FROM photo_trash')).toEqual([]);
  });

  it('trashes the new photo for the cron when it cannot be deleted after such a race', async () => {
    const env = await withItem();
    const prepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql: string) => {
      if (sql.startsWith('UPDATE items')) env.DB.sqlite.prepare('DELETE FROM items').run();
      return prepare(sql);
    };
    env.PHOTOS.delete = async () => Promise.reject(new Error('KV down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await patchItem(env, { name: 'New' }, JPEG);
    expect(res.status).toBe(404);
    expect(rows(env, 'SELECT key FROM photo_trash')).toEqual([{ key: 'photo/user-test/item-1' }]);
  });

  it('sets no photoVersion without a photo', async () => {
    const env = await withItem();
    await patchItem(env, { name: 'New', backgroundRemoved: true });
    expect(storedItem(env)).not.toHaveProperty('photoVersion');
    expect(storedItem(env)).not.toHaveProperty('backgroundRemoved');
  });

  it('drops the subcategories that are not in the new category', async () => {
    const env = await withItem();
    const res = await patchItem(env, { category: 'bottom' });
    expect(((await res.json()) as { item: Json }).item).toMatchObject({ category: 'bottom', subcategories: [] });
    const kept = await patchItem(env, { category: 'bottom', subcategories: ['sub-3', 'sub-1'] });
    expect(((await kept.json()) as { item: Json }).item.subcategories).toEqual(['sub-3']);
  });

  it("can't assign another account's subcategory", async () => {
    const env = await withItem();
    await postSub(env, { id: 'bea-sub', category: 'top', name: 'Mine' }, BEA);
    await patchItem(env, { subcategories: ['bea-sub', 'sub-2'] });
    expect(storedItem(env).subcategories).toEqual(['sub-2']);
  });

  it("can't edit another account's piece", async () => {
    const env = await withItem();
    const res = await patchItem(env, { name: 'Mine' }, null, 'item-1', BEA);
    expect(res.status).toBe(404);
    expect(storedItem(env).name).toBe('Pink Tee');
  });

  it('answers 404 for a missing piece or an id that is not valid', async () => {
    const env = await withItem();
    for (const id of ['nope', 'a%2Fb']) {
      const res = await patchItem(env, { name: 'x' }, null, id);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found.' });
    }
  });

  it('answers 400 when there is no valid item field or the category is not valid', async () => {
    const env = await withItem();
    for (const body of ['not json', 'null', '[1]', '"x"']) {
      const res = await patchItem(env, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Please send a valid piece of clothing.' });
    }
    const noField = await app.request('/api/items/item-1', { method: 'PATCH', headers: ME as HeadersInit, body: new FormData() }, env);
    expect(noField.status).toBe(400);
    expect((await patchItem(env, { category: 'hat' })).status).toBe(400);
    expect(storedItem(env).category).toBe('top');
  });

  it('refuses a photo over 3 MB and one that is not a PNG, WebP or JPEG, changing nothing', async () => {
    const env = await withItem();
    const big = await patchItem(env, { name: 'New' }, photoOf(PNG, 3 * MB + 1));
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: 'That photo is too large (up to 3 MB).' });
    const gif = await patchItem(env, { name: 'New' }, GIF);
    expect(gif.status).toBe(400);
    expect(await gif.json()).toEqual({ error: 'Please send a PNG, WebP or JPEG photo.' });
    expect(storedItem(env).name).toBe('Pink Tee');
    expect((await patchItem(env, { name: 'New' }, photoOf(PNG, 3 * MB))).status).toBe(200);
  });

  it('answers 503 and changes nothing when KV could not store the photo', async () => {
    const env = await withItem();
    env.PHOTOS.put = async () => Promise.reject(new Error('KV put failed: 429 Too Many Requests'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await patchItem(env, { name: 'New' }, JPEG);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Couldn't save the photo right now. Please try again later.", retryable: true });
    expect(storedItem(env)).toEqual({ ...ITEM, subcategories: ['sub-1'] });
    expect(env.PHOTOS.entries.get('photo/user-test/item-1')?.metadata).toEqual({ type: 'image/png' });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('makes at most 4 D1 and KV calls', async () => {
    const env = await withItem();
    const prepare = vi.spyOn(env.DB, 'prepare');
    const put = vi.spyOn(env.PHOTOS, 'put');
    await patchItem(env, { subcategories: ['sub-1'] }, JPEG);
    const closetCalls = prepare.mock.calls.filter(([sql]) => !sql.includes('sessions') && !sql.includes('users'));
    expect(closetCalls.length + put.mock.calls.length).toBe(4);
  });

  it('keeps the piece where it is in the closet order', async () => {
    const env = await withItem();
    vi.setSystemTime(NOW + 1000);
    await postItem(env, { ...ITEM, id: 'item-2' });
    await patchItem(env, { name: 'Edited' });
    expect((await closetOf(env)).items.map((item) => item.id)).toEqual(['item-1', 'item-2']);
  });
});

describe('subcategory and item edit limits', () => {
  const writes: [string, (env: TestEnv) => Promise<Response>][] = [
    ['POST /api/subcategories', (env) => postSub(env)],
    ['PATCH /api/subcategories/:id', (env) => patchSub(env, 'sub-1', { name: 'X' })],
    ['DELETE /api/subcategories/:id', (env) => remove(env, '/api/subcategories/sub-1')],
    ['PATCH /api/items/:id', (env) => patchItem(env, {})],
  ];

  it.each(writes)('limits %s once per request, per account', async (_name, send) => {
    const limiter = rateLimiter(true);
    await send(testEnv({ WRITE_LIMITER: limiter }));
    expect(limiter.keys).toEqual(['user:user-test']);
  });

  it.each(writes)('answers %s with 429 when the account is over the limit', async (_name, send) => {
    const res = await send(testEnv({ WRITE_LIMITER: rateLimiter(false) }));
    expect(res.status).toBe(429);
  });

  it('gives a piece edit room for a 3 MB photo but refuses a body over 4 MB', async () => {
    const env = testEnv();
    await postItem(env);
    expect((await patchItem(env, {}, photoOf(PNG, 3 * MB))).status).toBe(200);
    const res = await patchItem(env, {}, photoOf(PNG, 4 * MB + 1));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'That upload is too large.', retryable: false });
  });

  it('keeps the small body limit for subcategories', async () => {
    const res = await app.request(
      '/api/subcategories',
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...ME }, body: 'x'.repeat(1024 * 1024 + 1) },
      testEnv(),
    );
    expect(res.status).toBe(413);
  });
});

describe('each account has its own closet', () => {
  it("can't see, read, change or delete another account's things", async () => {
    const env = withBea();
    await postItem(env);
    await sendJson(env, 'POST', '/api/looks', LOOK);
    await sendJson(env, 'POST', '/api/plans', PLAN);

    expect(await closetOf(env, BEA)).toEqual({ items: [], looks: [], plans: [], subcategories: [] });
    expect((await get(env, '/api/items/item-1/photo', BEA)).status).toBe(404);
    expect((await sendJson(env, 'PATCH', '/api/plans/plan-1', { notes: 'x' }, BEA)).status).toBe(404);
    for (const path of ['/api/items/item-1', '/api/looks/look-1', '/api/plans/plan-1']) {
      expect((await remove(env, path, BEA)).status).toBe(200);
    }

    expect(await closetOf(env)).toEqual({ items: [ITEM], looks: [LOOK], plans: [PLAN], subcategories: [] });
    expect(env.PHOTOS.entries.has('photo/user-test/item-1')).toBe(true);
  });

  it('lets two accounts use the same id', async () => {
    const env = withBea();
    await postItem(env);
    expect((await postItem(env, ITEM, JPEG, BEA)).status).toBe(201);
    expect(env.PHOTOS.entries.get('photo/user-bea/item-1')?.metadata).toEqual({ type: 'image/jpeg' });
  });
});

describe('closet write limits', () => {
  const writes: [string, (env: TestEnv) => Promise<Response>][] = [
    ['POST /api/items', (env) => postItem(env)],
    ['DELETE /api/items/:id', (env) => remove(env, '/api/items/item-1')],
    ['POST /api/looks', (env) => sendJson(env, 'POST', '/api/looks', LOOK)],
    ['DELETE /api/looks/:id', (env) => remove(env, '/api/looks/look-1')],
    ['POST /api/plans', (env) => sendJson(env, 'POST', '/api/plans', PLAN)],
    ['PATCH /api/plans/:id', (env) => sendJson(env, 'PATCH', '/api/plans/plan-1', {})],
    ['DELETE /api/plans/:id', (env) => remove(env, '/api/plans/plan-1')],
  ];

  it.each(writes)('limits %s once per request, per account', async (_name, send) => {
    const limiter = rateLimiter(true);
    const LIMITER = rateLimiter(true);
    await send(testEnv({ WRITE_LIMITER: limiter, LIMITER }));
    expect(limiter.keys).toEqual(['user:user-test']);
    expect(LIMITER.keys).toEqual([]);
  });

  it.each(writes)('answers %s with 429 when the account is over the limit', async (_name, send) => {
    const res = await send(testEnv({ WRITE_LIMITER: rateLimiter(false) }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Too many requests. Please wait a minute and try again.', retryable: true });
  });

  it('limits before reading a large photo', async () => {
    const res = await postItem(testEnv({ WRITE_LIMITER: rateLimiter(false) }), ITEM, photoOf(PNG, 4 * MB + 1));
    expect(res.status).toBe(429);
  });

  it('does not limit reading', async () => {
    const limiter = rateLimiter(false);
    const env = testEnv({ WRITE_LIMITER: limiter });
    expect((await get(env, '/api/closet')).status).toBe(200);
    expect((await get(env, '/api/items/item-1/photo')).status).toBe(404);
    expect(limiter.keys).toEqual([]);
  });
});

describe('cross-site requests', () => {
  const BLOCKED = { error: 'This request came from another site, so it was blocked.' };

  it('refuses a form post from another site', async () => {
    const env = testEnv();
    const res = await postItem(env, ITEM, PNG, { ...SIGNED_IN, Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(BLOCKED);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(env.PHOTOS.entries.size).toBe(0);
  });

  it('refuses a delete with no Origin', async () => {
    const res = await remove(testEnv(), '/api/items/item-1', SIGNED_IN);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(BLOCKED);
  });

  it('lets the app itself through', async () => {
    expect((await postItem(testEnv(), ITEM, PNG, { ...SIGNED_IN, Origin: 'http://localhost' })).status).toBe(201);
    const fromSameSite = { ...SIGNED_IN, 'Sec-Fetch-Site': 'same-origin' };
    expect((await remove(testEnv(), '/api/items/item-1', fromSameSite)).status).toBe(200);
  });
});

describe('deleting the account', () => {
  it('deletes the closet and up to 40 photos now, leaving the rest in the trash', async () => {
    const env = withBea();
    seed(env, 'items', 45);
    seed(env, 'looks', 2);
    seed(env, 'plans', 2);
    seed(env, 'subcategories', 2);
    seed(env, 'items', 1, 'user-bea');

    const res = await remove(env, '/api/me');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    for (const table of ['items', 'looks', 'plans', 'subcategories']) {
      expect(rows(env, `SELECT user_id FROM ${table} WHERE user_id = ?`, TEST_USER.id)).toEqual([]);
    }
    const left = [...env.PHOTOS.entries.keys()];
    expect(left.filter((key) => key.startsWith('photo/user-test/'))).toHaveLength(5);
    expect(left).toContain('photo/user-bea/seed-0');
    expect(rows(env, 'SELECT key FROM photo_trash').map((row) => row.key).sort()).toEqual(
      left.filter((key) => key.startsWith('photo/user-test/')).sort(),
    );
  });

  it("keeps another account's photo whose piece was saved again after it was trashed", async () => {
    const env = withBea();
    await postItem(env, ITEM, PNG, BEA);
    env.DB.sqlite.prepare('INSERT INTO photo_trash (key, added_at) VALUES (?, ?)').run('photo/user-bea/item-1', NOW - 1);

    await remove(env, '/api/me');

    expect(env.PHOTOS.entries.has('photo/user-bea/item-1')).toBe(true);
    expect(rows(env, 'SELECT key FROM photo_trash')).toEqual([]);
  });

  it('still answers that the account is gone when the photo cleanup fails, leaving it to the cron', async () => {
    const env = testEnv();
    seed(env, 'items', 2);
    const prepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql: string) => {
      if (sql.startsWith('SELECT key')) throw new Error('db down');
      return prepare(sql);
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await remove(env, '/api/me');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect(rows(env, 'SELECT id FROM users')).toEqual([]);
    expect(rows(env, 'SELECT key FROM photo_trash')).toHaveLength(2);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

describe('the photo trash cron', () => {
  const runCron = (env: TestEnv) => worker.scheduled!({} as ScheduledController, env, {} as ExecutionContext);

  it('deletes 40 trashed photos a run, oldest first', async () => {
    const env = testEnv();
    trash(env, 45);

    await runCron(env);
    expect(rows(env, 'SELECT key FROM photo_trash ORDER BY added_at').map((row) => row.key)).toEqual(
      [40, 41, 42, 43, 44].map((i) => `photo/gone/item-${i}`),
    );
    expect(env.PHOTOS.entries.size).toBe(5);

    await runCron(env);
    expect(rows(env, 'SELECT key FROM photo_trash')).toEqual([]);
    expect(env.PHOTOS.entries.size).toBe(0);
  });

  it('keeps the photo of a piece that was saved again, and takes its key out of the trash', async () => {
    const env = testEnv();
    await postItem(env);
    env.DB.sqlite.prepare('INSERT INTO photo_trash (key, added_at) VALUES (?, ?)').run('photo/user-test/item-1', NOW);
    trash(env, 1);

    await runCron(env);

    expect([...env.PHOTOS.entries.keys()]).toEqual(['photo/user-test/item-1']);
    expect(rows(env, 'SELECT key FROM photo_trash')).toEqual([]);
  });

  it('keeps a key in the trash when KV could not delete it', async () => {
    const env = testEnv();
    trash(env, 2);
    const kvDelete = env.PHOTOS.delete.bind(env.PHOTOS);
    env.PHOTOS.delete = async (key: string) => (key.endsWith('item-0') ? Promise.reject(new Error('kv down')) : kvDelete(key));

    await runCron(env);

    expect(rows(env, 'SELECT key FROM photo_trash')).toEqual([{ key: 'photo/gone/item-0' }]);
  });
});
