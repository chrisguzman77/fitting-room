import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createItem,
  createLook,
  createPlan,
  createSubcategory,
  deleteItem,
  deleteLook,
  deletePlan,
  deleteSubcategory,
  fetchCloset,
  fetchPhoto,
  patchItem,
  patchPlan,
  patchSubcategory,
} from './closet';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// Answers every request with `response` and returns the mock, so tests can check what was sent.
function answer(response) {
  const fetchMock = vi.fn(async () => response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe('closet API', () => {
  it('fetchCloset gets the lists', async () => {
    const closet = { items: [{ id: 'item-1' }], looks: [], plans: [], subcategories: [{ id: 'subcat-1', category: 'top', name: 'Work' }] };
    const fetchMock = answer(json(closet));
    expect(await fetchCloset()).toEqual(closet);
    expect(fetchMock).toHaveBeenCalledWith('/api/closet', { credentials: 'same-origin' });
  });

  it('fetchPhoto gives the photo as a data URL of its type', async () => {
    const fetchMock = answer(new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'Content-Type': 'image/png' } }));
    expect(await fetchPhoto('item-1')).toBe('data:image/png;base64,iVBORw==');
    expect(fetchMock).toHaveBeenCalledWith('/api/items/item-1/photo', { credentials: 'same-origin' });
  });

  it('createItem sends the item as JSON text and the photo as a file, without the image data URL', async () => {
    const saved = { id: 'item-1', name: 'Shirt', category: 'top' };
    const fetchMock = answer(json({ item: saved }, 201));
    const photo = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

    expect(await createItem({ id: 'item-1', name: 'Shirt', category: 'top', image: 'data:image/png;base64,AQID' }, photo)).toEqual(saved);

    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/items');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect(JSON.parse(init.body.get('item'))).toEqual({ id: 'item-1', name: 'Shirt', category: 'top' });
    const sent = init.body.get('photo');
    expect(sent.type).toBe('image/png');
    expect([...new Uint8Array(await sent.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('createItem takes a 200 "already there" as done', async () => {
    answer(json({ item: { id: 'item-1' } }, 200));
    expect(await createItem({ id: 'item-1' }, new Blob([]))).toEqual({ id: 'item-1' });
  });

  it('patchItem sends the changes as JSON text and a new photo as a file', async () => {
    const saved = { id: 'item-1', name: 'Blazer', category: 'top', subcategories: ['subcat-1'], photoVersion: 1766000000000 };
    const fetchMock = answer(json({ item: saved }));
    const photo = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

    const changes = { name: 'Blazer', subcategories: ['subcat-1'], backgroundRemoved: true, image: 'data:image/png;base64,AQID' };
    expect(await patchItem('item-1', changes, photo)).toEqual(saved);

    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/items/item-1');
    expect(init.method).toBe('PATCH');
    expect(init.body).toBeInstanceOf(FormData);
    expect(JSON.parse(init.body.get('item'))).toEqual({ name: 'Blazer', subcategories: ['subcat-1'], backgroundRemoved: true });
    expect([...new Uint8Array(await init.body.get('photo').arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('patchItem without a photo sends no photo part', async () => {
    const fetchMock = answer(json({ item: { id: 'item-1', name: 'Blazer' } }));
    await patchItem('item-1', { name: 'Blazer' });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.body.has('photo')).toBe(false);
    expect(JSON.parse(init.body.get('item'))).toEqual({ name: 'Blazer' });
  });

  it.each([
    ['createLook', () => createLook({ id: 'look-1', aesthetic: 'cozy' }), '/api/looks', 'POST', { id: 'look-1', aesthetic: 'cozy' }, 'look'],
    ['createPlan', () => createPlan({ id: 'plan-1', date: '2026-12-21' }), '/api/plans', 'POST', { id: 'plan-1', date: '2026-12-21' }, 'plan'],
    ['patchPlan', () => patchPlan('plan-1', { notes: 'Bring a scarf' }), '/api/plans/plan-1', 'PATCH', { notes: 'Bring a scarf' }, 'plan'],
    [
      'createSubcategory',
      () => createSubcategory({ id: 'subcat-1', category: 'top', name: 'Work' }),
      '/api/subcategories',
      'POST',
      { id: 'subcat-1', category: 'top', name: 'Work' },
      'subcategory',
    ],
    ['patchSubcategory', () => patchSubcategory('subcat-1', { name: 'Office' }), '/api/subcategories/subcat-1', 'PATCH', { name: 'Office' }, 'subcategory'],
  ])('%s sends JSON and gives back the saved one', async (_, call, path, method, body, key) => {
    const fetchMock = answer(json({ [key]: { id: 'saved' } }, method === 'POST' ? 201 : 200));
    expect(await call()).toEqual({ id: 'saved' });
    const [sentPath, init] = fetchMock.mock.calls[0];
    expect(sentPath).toBe(path);
    expect(init.method).toBe(method);
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual(body);
  });

  it.each([
    ['deleteItem', deleteItem, '/api/items/item-1'],
    ['deleteLook', deleteLook, '/api/looks/item-1'],
    ['deletePlan', deletePlan, '/api/plans/item-1'],
    ['deleteSubcategory', deleteSubcategory, '/api/subcategories/item-1'],
  ])('%s sends a DELETE', async (_, remove, path) => {
    const fetchMock = answer(json({ ok: true }));
    await remove('item-1');
    expect(fetchMock).toHaveBeenCalledWith(path, { credentials: 'same-origin', method: 'DELETE' });
  });

  it('throws the server message with its status on an error answer', async () => {
    answer(json({ error: 'Your closet is full. Remove something to add more.' }, 403));
    const error = await createLook({ id: 'look-1' }).catch((caught) => caught);
    expect(error.message).toBe('Your closet is full. Remove something to add more.');
    expect(error.status).toBe(403);
  });

  it('throws a general message when the error answer has none', async () => {
    answer(new Response('Bad gateway', { status: 502 }));
    const error = await deleteItem('item-1').catch((caught) => caught);
    expect(error.message).toBe('Something went wrong. Please try again.');
    expect(error.status).toBe(502);
  });

  it('fetchPhoto throws on a 404', async () => {
    answer(json({ error: 'Not found.' }, 404));
    await expect(fetchPhoto('item-1')).rejects.toMatchObject({ status: 404 });
  });
});
