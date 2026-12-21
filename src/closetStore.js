import { delMany, get, getMany, set, setMany, update } from 'idb-keyval';
import { createItem, createLook, createPlan, deleteItem, deleteLook, deletePlan, patchPlan } from './api/closet';
import { blobToDataUrl, preparePhoto } from './photoUpload';

// The phone's copy of one account's clothes, looks and plans, so the app opens at once and can be
// browsed offline. Every change goes to the account on the server first; the copy follows only once
// that worked, so the copy never holds something the account doesn't.

const LAST_USER = 'lastUser';
const copyKeys = (userId) => [`closet:${userId}`, `looks:${userId}`, `plans:${userId}`];

// Whose copy is open: the signed-in account, or when offline, the last one signed in.
let owner = null;
// The move and the sync check this, so work started for one account stops once it isn't the open one.
export const currentOwner = () => owner;

// Goes up with every change that reached the server, so a sync that read the account before it knows
// to read again instead of showing what it read.
let writes = 0;
export const writeCount = () => writes;

// Make an id that won't collide, even for two items saved in the same millisecond.
// crypto.randomUUID only exists on https/localhost, so fall back elsewhere (e.g. phone on LAN).
function makeId(prefix = 'item') {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// A save that may be sent again (the answer was lost) must keep one id, or the account gets it twice.
// A caller holds one `pending` per kind of thing it saves: it gives the same id while the same thing is
// being saved, a new one when the thing changed, and `pending.id = null` once the save worked.
export function pendingId(pending, thing, prefix) {
  const key = JSON.stringify(thing);
  if (!pending.id || pending.key !== key) {
    pending.id = makeId(prefix);
    pending.key = key;
  }
  return pending.id;
}

// Opens this account's copy, and remembers it so the app can open it offline next time.
export async function setOwner(userId) {
  owner = userId;
  await set(LAST_USER, userId);
}

export function getLastUser() {
  return get(LAST_USER);
}

// The open copy as { items, looks, plans }, or null when this phone has none yet.
export async function readCopy() {
  if (!owner) return null;
  const [items, looks, plans] = await getMany(copyKeys(owner));
  if (!items && !looks && !plans) return null;
  return { items: items || [], looks: looks || [], plans: plans || [] };
}

// Copy writes only go to the copy that is still open: an answer that arrives after signing out
// mustn't put the account's things back on the phone.
export async function writeCopy(userId, { items, looks, plans }) {
  if (userId !== owner) return;
  const [closetKey, looksKey, plansKey] = copyKeys(userId);
  await setMany([[closetKey, items], [looksKey, looks], [plansKey, plans]]);
}

// Called once a change has reached the server. With nobody signed in there is no copy to change.
async function changeCopy(userId, key, change) {
  writes += 1;
  if (!userId || userId !== owner) return;
  await update(`${key}:${userId}`, (list = []) => change(list));
}

// Puts records in the copy in one write, each in place of any with its id. Moving the old closet adds
// what it moved this way, a batch at a time, so the copy (photos included) isn't rewritten per record.
export function putInCopy(userId, key, records) {
  return changeCopy(userId, key, (list) => {
    const byId = new Map(records.map((record) => [record.id, record]));
    const kept = list.map((each) => {
      const replacement = byId.get(each.id);
      byId.delete(each.id);
      return replacement || each;
    });
    return [...kept, ...byId.values()];
  });
}

// After signing out, nothing of the account stays on the phone.
export async function clearCopy(userId) {
  if (!userId) return;
  if (owner === userId) owner = null;
  const keys = copyKeys(userId);
  if ((await get(LAST_USER)) === userId) keys.push(LAST_USER);
  await delMany(keys);
}

// Add one item and give it a unique id. Returns it with its id and photo.
export async function addItem(item) {
  const userId = owner;
  const photo = await preparePhoto(item.image, { transparent: item.backgroundRemoved !== false });
  const saved = await createItem({ ...item, id: item.id ?? makeId() }, photo);
  // The copy keeps the photo as uploaded, so this phone shows what the account's other devices get.
  const newItem = { ...saved, image: await blobToDataUrl(photo) };
  await changeCopy(userId, 'closet', (closet) => [...closet, newItem]);
  return newItem;
}

// Remove one item by its id.
export async function removeItem(id) {
  const userId = owner;
  await deleteItem(id);
  await changeCopy(userId, 'closet', (closet) => closet.filter((item) => item.id !== id));
}

// ---------- Saved looks (Lookbook) ----------

export async function saveLook(look) {
  const userId = owner;
  const newLook = await createLook({ ...look, id: look.id ?? makeId('look'), savedAt: new Date().toISOString() });
  await changeCopy(userId, 'looks', (looks) => [...looks, newLook]);
  return newLook;
}

export async function removeLook(id) {
  const userId = owner;
  await deleteLook(id);
  await changeCopy(userId, 'looks', (looks) => looks.filter((look) => look.id !== id));
}

// ---------- Planned outfits (My Week) ----------
// Kept apart from Lookbook favorites: a plan is an outfit pinned to a calendar date.
// Plans for dates outside the visible week stay stored until they are removed.

export async function addPlan(plan) {
  const userId = owner;
  const newPlan = await createPlan({ ...plan, id: plan.id ?? makeId('plan'), createdAt: new Date().toISOString() });
  await changeCopy(userId, 'plans', (plans) => [...plans, newPlan]);
  return newPlan;
}

// Returns the updated plan, or null if it no longer exists.
export async function updatePlan(id, changes) {
  const userId = owner;
  let updated;
  try {
    updated = await patchPlan(id, changes);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
  await changeCopy(userId, 'plans', (plans) => plans.map((plan) => (plan.id === id ? updated : plan)));
  return updated;
}

export async function removePlan(id) {
  const userId = owner;
  await deletePlan(id);
  await changeCopy(userId, 'plans', (plans) => plans.filter((plan) => plan.id !== id));
}
