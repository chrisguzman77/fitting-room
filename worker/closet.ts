import { Hono, type Context } from 'hono';
import {
  cleanItem,
  cleanLook,
  cleanPlan,
  cleanSubcategory,
  cleanSubcategoryName,
  isId,
  type Look,
  type Plan,
  type Subcategory,
} from './closetData';
import type { AppEnv, Bindings } from './index';
import { logError } from './log';
import { readJson } from './readJson';

// The signed-in person's clothes, Lookbook looks, My Week plans and subcategories (rows in D1) and clothing photos
// (in KV, keyed by account and piece). Mounted at /api; every query is limited to the session's user.

type Table = 'items' | 'looks' | 'plans' | 'subcategories';

const CAPS: Record<'items' | 'looks' | 'plans', number> = { items: 1000, looks: 1000, plans: 2000 };
const FULL = 'Your closet is full. Remove something to add more.';
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
// Each KV and D1 call counts toward the Free plan's 50 per request, so the trash is emptied in batches.
const TRASH_BATCH = 40;
// The only item fields an edit may touch (backgroundRemoved and cropped only come with a new photo).
const ITEM_CHANGES = ['name', 'category', 'color', 'warmth', 'subcategories'] as const;
const PHOTO_CHANGES = ['backgroundRemoved', 'cropped'] as const;
const MAX_SUBCATEGORIES_PER_CATEGORY = 20;
const NAME_TAKEN = 'You already have a subcategory with that name.';
// The only plan fields a change may touch.
const PLAN_CHANGES = ['date', 'occasion', 'notes', 'outfit'] as const;

const photoKey = (userId: string, itemId: string) => `photo/${userId}/${itemId}`;

// The type comes from the photo's first bytes, never from what the client says it is.
function photoType(bytes: Uint8Array): string | null {
  const startsWith = (offset: number, signature: number[]) => signature.every((byte, i) => bytes[offset + i] === byte);
  if (startsWith(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // "RIFF", four bytes of size, then "WEBP".
  if (startsWith(0, [0x52, 0x49, 0x46, 0x46]) && startsWith(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

// The multipart `item` field's JSON, or null (which cleanItem refuses).
function parseJson(text: unknown): unknown {
  try {
    return typeof text === 'string' ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

// The photo field of an add or an edit, checked the same way for both: a file of up to 3 MB whose first
// bytes say PNG, WebP or JPEG. Gives the answer to send when it isn't.
async function readPhoto(
  photo: unknown,
): Promise<{ bytes: ArrayBuffer; type: string } | { refusal: { error: string }; status: 400 | 413 }> {
  const notPhoto = { refusal: { error: 'Please send a PNG, WebP or JPEG photo.' }, status: 400 } as const;
  if (!photo || typeof photo === 'string') return notPhoto;
  const file = photo as File;
  if (file.size > MAX_PHOTO_BYTES) return { refusal: { error: 'That photo is too large (up to 3 MB).' }, status: 413 };
  const bytes = await file.arrayBuffer();
  const type = photoType(new Uint8Array(bytes));
  return type ? { bytes, type } : notPhoto;
}

// The saved record for this id (if any) and how many the person has, in one D1 call.
async function lookUp(db: D1Database, table: Table, userId: string, id: string) {
  const found = await db
    .prepare(
      `SELECT (SELECT data FROM ${table} WHERE user_id = ? AND id = ?) AS saved,
              (SELECT COUNT(*) FROM ${table} WHERE user_id = ?) AS count`,
    )
    .bind(userId, id, userId)
    .first<{ saved: string | null; count: number }>();
  // A SELECT without FROM always gives one row.
  return found!;
}

// Of these subcategory ids, the ones this person has in this category, in the order given. One D1 call.
async function ownedSubcategories(db: D1Database, userId: string, category: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT id FROM subcategories
       WHERE user_id = ? AND json_extract(data, '$.category') = ? AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, category, JSON.stringify(ids))
    .all<{ id: string }>();
  const owned = new Set(results.map((row) => row.id));
  return ids.filter((id) => owned.has(id));
}

// False when a request for the same id saved it first.
async function insert(db: D1Database, table: Table, userId: string, record: { id: string }): Promise<boolean> {
  const { meta } = await db
    .prepare(`INSERT INTO ${table} (user_id, id, data, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .bind(userId, record.id, JSON.stringify(record), Date.now())
    .run();
  return meta.changes > 0;
}

// Deletes up to TRASH_BATCH trashed photos from KV, then their trash rows. A key KV couldn't delete
// stays for the next run. Used by the cron and right after an account is deleted.
// A trashed key whose piece was saved again (same id) now holds that piece's photo, so it only leaves the trash.
export async function emptyPhotoTrash(env: Pick<Bindings, 'DB' | 'PHOTOS'>): Promise<void> {
  // A key is photo/{userId}/{itemId} and neither id has a slash, so splitting it at the slash after
  // "photo/" (7th character on) gives both back, and the lookup uses the items primary key.
  const { results } = await env.DB.prepare(
    `SELECT key, EXISTS (
       SELECT 1 FROM items
       WHERE user_id = substr(key, 7, instr(substr(key, 7), '/') - 1)
         AND id = substr(key, 7 + instr(substr(key, 7), '/'))
     ) AS live
     FROM photo_trash ORDER BY added_at LIMIT ?`,
  )
    .bind(TRASH_BATCH)
    .all<{ key: string; live: number }>();
  if (results.length === 0) return;
  const live = results.filter((row) => row.live).map(({ key }) => key);
  const dead = results.filter((row) => !row.live).map(({ key }) => key);
  const outcomes = await Promise.allSettled(dead.map((key) => env.PHOTOS.delete(key)));
  const deleted = dead.filter((_, i) => outcomes[i].status === 'fulfilled');
  await env.DB.prepare('DELETE FROM photo_trash WHERE key IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...live, ...deleted]))
    .run();
}

const closet = new Hono<AppEnv>();

closet.get('/closet', async (c) => {
  const userId = c.get('user')!.id;
  const list = (table: Table) =>
    c.env.DB.prepare(`SELECT data FROM ${table} WHERE user_id = ? ORDER BY created_at, rowid`).bind(userId);
  const [items, looks, plans, subcategories] = await c.env.DB.batch<{ data: string }>([
    list('items'),
    list('looks'),
    list('plans'),
    list('subcategories'),
  ]);
  // The rows already hold JSON, so they're joined as they are: parsing and re-encoding a full
  // closet could use up the Free plan's 10 ms of CPU.
  const json = ({ results }: D1Result<{ data: string }>) => `[${results.map((row) => row.data).join(',')}]`;
  return c.body(
    `{"items":${json(items)},"looks":${json(looks)},"plans":${json(plans)},"subcategories":${json(subcategories)}}`,
    200,
    { 'Content-Type': 'application/json' },
  );
});

closet.get('/items/:id/photo', async (c) => {
  const id = c.req.param('id');
  const photo = isId(id)
    ? await c.env.PHOTOS.getWithMetadata<{ type: string }>(photoKey(c.get('user')!.id, id), 'stream')
    : null;
  if (!photo?.value || !photo.metadata) return c.json({ error: 'Not found.' }, 404);
  return c.body(photo.value, 200, { 'Content-Type': photo.metadata.type });
});

// A create sent again (say, after a dropped connection) gets the saved record back with 200, so moving
// a closet in can resume without duplicates. A full closet only turns away new records.
closet.post('/items', async (c) => {
  const userId = c.get('user')!.id;
  const form = await c.req.formData().catch(() => null);
  const item = cleanItem(parseJson(form?.get('item')));
  if (!item) return c.json({ error: 'Please send a valid piece of clothing.' }, 400);
  item.subcategories = await ownedSubcategories(c.env.DB, userId, item.category, item.subcategories);
  // Only an edit that replaces the photo sets a photoVersion.
  delete item.photoVersion;

  const { saved, count } = await lookUp(c.env.DB, 'items', userId, item.id);
  if (saved) return c.json({ item: JSON.parse(saved) }, 200);
  if (count >= CAPS.items) return c.json({ error: FULL }, 403);

  const photo = await readPhoto(form?.get('photo'));
  if ('refusal' in photo) return c.json(photo.refusal, photo.status);
  const { bytes, type } = photo;

  // Photo first, then the row, so a saved row always has its photo.
  const key = photoKey(userId, item.id);
  try {
    await c.env.PHOTOS.put(key, bytes, { metadata: { type } });
  } catch (error) {
    // Most likely the Free plan's 1,000 KV writes a day are used up. Nothing was saved, so a retry is safe.
    logError('Photo save failed:', error);
    return c.json({ error: "Couldn't save the photo right now. Please try again later.", retryable: true }, 503);
  }
  let added: boolean;
  try {
    added = await insert(c.env.DB, 'items', userId, item);
  } catch (error) {
    await c.env.PHOTOS.delete(key);
    throw error;
  }
  // Not added: another request saved this piece meanwhile. Its photo is the same one, so it stays.
  return c.json({ item }, added ? 201 : 200);
});

// A photo KV couldn't delete goes to the trash for the cron.
async function deletePhoto(env: Pick<Bindings, 'DB' | 'PHOTOS'>, key: string): Promise<void> {
  try {
    await env.PHOTOS.delete(key);
  } catch (error) {
    logError('Photo delete failed, trashed for the cron:', error);
    await env.DB.prepare('INSERT OR IGNORE INTO photo_trash (key, added_at) VALUES (?, ?)').bind(key, Date.now()).run();
  }
}

// The item's row first, then its photo.
closet.delete('/items/:id', async (c) => {
  const id = c.req.param('id');
  if (!isId(id)) return c.json({ ok: true });
  const userId = c.get('user')!.id;
  await c.env.DB.prepare('DELETE FROM items WHERE user_id = ? AND id = ?').bind(userId, id).run();
  await deletePhoto(c.env, photoKey(userId, id));
  return c.json({ ok: true });
});

async function create(c: Context<AppEnv>, table: 'looks' | 'plans', record: Look | Plan) {
  const name = table === 'looks' ? 'look' : 'plan';
  const userId = c.get('user')!.id;
  const { saved, count } = await lookUp(c.env.DB, table, userId, record.id);
  if (saved) return c.json({ [name]: JSON.parse(saved) }, 200);
  if (count >= CAPS[table]) return c.json({ error: FULL }, 403);
  const added = await insert(c.env.DB, table, userId, record);
  return c.json({ [name]: record }, added ? 201 : 200);
}

async function deleteRow(c: Context<AppEnv>, table: 'looks' | 'plans') {
  const id = c.req.param('id');
  await c.env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ? AND id = ?`).bind(c.get('user')!.id, id).run();
  return c.json({ ok: true });
}

closet.post('/looks', async (c) => {
  const look = cleanLook(await readJson(c.req));
  if (!look) return c.json({ error: 'Please send a valid look.' }, 400);
  return create(c, 'looks', look);
});

closet.delete('/looks/:id', (c) => deleteRow(c, 'looks'));

closet.post('/plans', async (c) => {
  const plan = cleanPlan(await readJson(c.req));
  if (!plan) return c.json({ error: 'Please send a valid plan.' }, 400);
  return create(c, 'plans', plan);
});

closet.patch('/plans/:id', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('user')!.id;
  const row = await c.env.DB.prepare('SELECT data FROM plans WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .first<{ data: string }>();
  if (!row) return c.json({ error: 'Not found.' }, 404);

  const body = await readJson(c.req);
  const changes = Object.fromEntries(PLAN_CHANGES.filter((field) => field in body).map((field) => [field, body[field]]));
  const plan = cleanPlan({ ...JSON.parse(row.data), ...changes, updatedAt: new Date().toISOString() });
  if (!plan) return c.json({ error: 'Please send a valid plan.' }, 400);

  await c.env.DB.prepare('UPDATE plans SET data = ? WHERE user_id = ? AND id = ?').bind(JSON.stringify(plan), userId, id).run();
  return c.json({ plan });
});

closet.delete('/plans/:id', (c) => deleteRow(c, 'plans'));

// An edit of a saved piece, sent like an add. Only the listed fields change (and the photo's flags come with
// a new photo). The photo goes to KV first, then the row, so a saved row always has its photo.
closet.patch('/items/:id', async (c) => {
  const id = c.req.param('id');
  if (!isId(id)) return c.json({ error: 'Not found.' }, 404);
  const userId = c.get('user')!.id;
  const row = await c.env.DB.prepare('SELECT data FROM items WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .first<{ data: string }>();
  if (!row) return c.json({ error: 'Not found.' }, 404);

  const form = await c.req.formData().catch(() => null);
  const body = parseJson(form?.get('item'));
  // No photo field means the photo stays. A field that isn't a good photo file is refused, as when adding.
  const newPhoto = form?.has('photo') ? await readPhoto(form.get('photo')) : null;
  if (newPhoto && 'refusal' in newPhoto) return c.json(newPhoto.refusal, newPhoto.status);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return c.json({ error: 'Please send a valid piece of clothing.' }, 400);
  }
  const changeable: readonly string[] = newPhoto ? [...ITEM_CHANGES, ...PHOTO_CHANGES] : ITEM_CHANGES;
  const changes = Object.fromEntries(Object.entries(body).filter(([field]) => changeable.includes(field)));
  const saved = JSON.parse(row.data);
  // The old photo's flags describe the old photo, so a new photo keeps only the flags sent with it.
  if (newPhoto) {
    delete saved.backgroundRemoved;
    delete saved.cropped;
  }
  const item = cleanItem({ ...saved, ...changes });
  if (!item) return c.json({ error: 'Please send a valid piece of clothing.' }, 400);
  // A piece's subcategories belong to its category, so a category change drops the old ones.
  item.subcategories = await ownedSubcategories(c.env.DB, userId, item.category, item.subcategories);

  const key = photoKey(userId, id);
  if (newPhoto) {
    try {
      await c.env.PHOTOS.put(key, newPhoto.bytes, { metadata: { type: newPhoto.type } });
    } catch (error) {
      // Most likely the Free plan's 1,000 KV writes a day are used up. Nothing changed, so a retry is safe.
      logError('Photo save failed:', error);
      return c.json({ error: "Couldn't save the photo right now. Please try again later.", retryable: true }, 503);
    }
    item.photoVersion = Date.now();
  }

  const { meta } = await c.env.DB.prepare('UPDATE items SET data = ? WHERE user_id = ? AND id = ?')
    .bind(JSON.stringify(item), userId, id)
    .run();
  if (meta.changes === 0) {
    // The piece was deleted while this edit ran, so the photo just saved belongs to nothing.
    if (newPhoto) await deletePhoto(c.env, key);
    return c.json({ error: 'Not found.' }, 404);
  }
  return c.json({ item });
});

// Every subcategory the person has in this category (the one asked about included), in one D1 call.
async function inCategory(db: D1Database, userId: string, category: string, id: string): Promise<Subcategory[]> {
  const { results } = await db
    .prepare(
      `SELECT data FROM subcategories
       WHERE user_id = ? AND (id = ? OR json_extract(data, '$.category') = ?) ORDER BY created_at, rowid`,
    )
    .bind(userId, id, category)
    .all<{ data: string }>();
  return results.map((row) => JSON.parse(row.data) as Subcategory);
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

closet.post('/subcategories', async (c) => {
  const userId = c.get('user')!.id;
  const subcategory = cleanSubcategory(await readJson(c.req));
  if (!subcategory) return c.json({ error: 'Please send a valid subcategory.' }, 400);

  const rows = await inCategory(c.env.DB, userId, subcategory.category, subcategory.id);
  const saved = rows.find((row) => row.id === subcategory.id);
  if (saved) return c.json({ subcategory: saved }, 200);
  if (rows.length >= MAX_SUBCATEGORIES_PER_CATEGORY) {
    return c.json({ error: `You can have up to ${MAX_SUBCATEGORIES_PER_CATEGORY} subcategories in each category.` }, 403);
  }
  if (rows.some((row) => sameName(row.name, subcategory.name))) return c.json({ error: NAME_TAKEN }, 409);

  const added = await insert(c.env.DB, 'subcategories', userId, subcategory);
  return c.json({ subcategory }, added ? 201 : 200);
});

closet.patch('/subcategories/:id', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('user')!.id;
  // One read gives every subcategory in the target's category (the category never changes), the target included.
  const { results } = isId(id)
    ? await c.env.DB.prepare(
        `SELECT data FROM subcategories
         WHERE user_id = ?1 AND json_extract(data, '$.category') =
           (SELECT json_extract(data, '$.category') FROM subcategories WHERE user_id = ?1 AND id = ?2)`,
      )
        .bind(userId, id)
        .all<{ data: string }>()
    : { results: [] };
  const rows = results.map((row) => JSON.parse(row.data) as Subcategory);
  const saved = rows.find((row) => row.id === id);
  if (!saved) return c.json({ error: 'Not found.' }, 404);

  const name = cleanSubcategoryName((await readJson(c.req)).name);
  if (!name) return c.json({ error: 'Please give the subcategory a name.' }, 400);
  if (rows.some((row) => row.id !== id && sameName(row.name, name))) return c.json({ error: NAME_TAKEN }, 409);

  const subcategory = { ...saved, name };
  await c.env.DB.prepare('UPDATE subcategories SET data = ? WHERE user_id = ? AND id = ?')
    .bind(JSON.stringify(subcategory), userId, id)
    .run();
  return c.json({ subcategory });
});

// The row goes, and so does its id in every piece that has it (json() keeps the new list a list).
closet.delete('/subcategories/:id', async (c) => {
  const id = c.req.param('id');
  if (!isId(id)) return c.json({ ok: true });
  const userId = c.get('user')!.id;
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM subcategories WHERE user_id = ? AND id = ?').bind(userId, id),
    c.env.DB.prepare(
      `UPDATE items SET data = json_set(data, '$.subcategories',
         json((SELECT json_group_array(value) FROM json_each(items.data, '$.subcategories') WHERE value <> ?)))
       WHERE user_id = ? AND EXISTS (SELECT 1 FROM json_each(items.data, '$.subcategories') WHERE value = ?)`,
    ).bind(id, userId, id),
  ]);
  return c.json({ ok: true });
});

export default closet;
