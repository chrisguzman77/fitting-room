import { apiFetch } from './config';
import { blobToDataUrl } from '../photoUpload';

// The account's clothes, looks, plans and subcategories on the server. One function per route; an error
// answer throws its message, with `status` so callers can tell a 429 or 404 apart.

async function check(response) {
  if (response.ok) return response;
  const data = await response.json().catch(() => ({}));
  throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: response.status });
}

async function send(path, init) {
  return (await check(await apiFetch(path, init))).json();
}

function sendJson(path, method, body) {
  return send(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

const at = (kind, id) => `/api/${kind}/${encodeURIComponent(id)}`;

// { items, looks, plans, subcategories }; items come without photos.
export function fetchCloset() {
  return send('/api/closet');
}

export async function fetchPhoto(id) {
  const response = await check(await apiFetch(`${at('items', id)}/photo`));
  return blobToDataUrl(await response.blob());
}

// The photo goes as a file, so the item's own data URL is left out of its JSON.
export async function createItem(item, photo) {
  const body = new FormData();
  body.append('item', JSON.stringify({ ...item, image: undefined }));
  body.append('photo', photo);
  return (await send('/api/items', { method: 'POST', body })).item;
}

// Only the changed fields go. A new photo goes as a file, as in createItem; without one the server
// keeps the current photo.
export async function patchItem(id, changes, photo) {
  const body = new FormData();
  body.append('item', JSON.stringify({ ...changes, image: undefined }));
  if (photo) body.append('photo', photo);
  return (await send(at('items', id), { method: 'PATCH', body })).item;
}

export async function deleteItem(id) {
  await send(at('items', id), { method: 'DELETE' });
}

export async function createLook(look) {
  return (await sendJson('/api/looks', 'POST', look)).look;
}

export async function deleteLook(id) {
  await send(at('looks', id), { method: 'DELETE' });
}

export async function createPlan(plan) {
  return (await sendJson('/api/plans', 'POST', plan)).plan;
}

export async function patchPlan(id, changes) {
  return (await sendJson(at('plans', id), 'PATCH', changes)).plan;
}

export async function deletePlan(id) {
  await send(at('plans', id), { method: 'DELETE' });
}

export async function createSubcategory(subcategory) {
  return (await sendJson('/api/subcategories', 'POST', subcategory)).subcategory;
}

export async function patchSubcategory(id, changes) {
  return (await sendJson(at('subcategories', id), 'PATCH', changes)).subcategory;
}

export async function deleteSubcategory(id) {
  await send(at('subcategories', id), { method: 'DELETE' });
}
