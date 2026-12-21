// Test helpers (not used by the app): a stand-in for the closet API in worker/closet.ts, and for preparePhoto.
// The server refuses what the real one refuses: a non-object, a bad id, an item without a valid category or
// a PNG/WebP/JPEG photo, or a plan without a real date (400); a full closet (403); a photo over 3 MB (413).
// Creating an id that is already there answers 200 with the saved record.
// Subcategories follow the real rules too: a name of 1-30 characters after clipping, unique in its category
// ignoring case (409), at most 20 per category (403). An item keeps only ids of its own category's
// subcategories, and an edit that replaces the photo gives the item a new photoVersion.

const ID = /^[A-Za-z0-9_.:-]{1,100}$/
const CATEGORIES = ['top', 'bottom', 'dress', 'shoes', 'accessory']
const SUBCATEGORY_CATEGORIES = ['top', 'bottom', 'dress', 'shoes']
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const MAX_PHOTO_BYTES = 3 * 1024 * 1024
const MAX_SUBCATEGORIES = 20
const WRAPPER = { items: 'item', looks: 'look', plans: 'plan', subcategories: 'subcategory' }

// A photo the fake server accepts: PNG's first bytes, then `text` so tests can tell photos apart.
export function pngPhoto(text) {
  return new Blob([new Uint8Array(PNG), text], { type: 'image/png' })
}

// Like preparePhoto: a photo that is missing or can't be read (here: has BROKEN in it) throws.
export async function fakePreparePhoto(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/') || dataUrl.includes('BROKEN')) {
    throw new Error('Could not read the photo.')
  }
  return pngPhoto(dataUrl)
}

function realDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

// Like the server's clip(): whitespace runs become one space, then trimmed and cut to `max`.
const clip = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')

function valid(kind, record) {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return false
  if (typeof record.id !== 'string' || !ID.test(record.id)) return false
  if (kind === 'items') return CATEGORIES.includes(record.category)
  if (kind === 'plans') return realDate(record.date)
  if (kind === 'subcategories') return SUBCATEGORY_CATEGORIES.includes(record.category) && clip(record.name, 30) !== ''
  return true
}

function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status })

// server.fetch goes in place of fetch. server.user is who is signed in. server.fail(method, path) can
// answer a status instead (say 503 or 429), or 'offline' to fail like a lost connection.
// server.afterCloset() runs after GET /api/closet has read the account and before it answers.
export function fakeServer({ caps = { items: 1000, looks: 1000, plans: 2000 } } = {}) {
  const accounts = new Map()

  const server = {
    user: 'u1',
    requests: [],
    fail: () => null,
    afterCloset: async () => {},
    account(userId = server.user) {
      if (!accounts.has(userId)) {
        accounts.set(userId, { items: new Map(), looks: new Map(), plans: new Map(), subcategories: new Map(), photos: new Map() })
      }
      return accounts.get(userId)
    },
    fetch: async (path, init = {}) => {
      const method = init.method || 'GET'
      const failure = server.fail(method, path)
      if (failure === 'offline') throw new TypeError('Load failed')
      const response = failure ? json({ error: 'Please try again later.' }, failure) : await answer(method, path, init)
      server.requests.push([method, path, response.status])
      return response
    },
  }

  // The item's subcategory ids, kept only when they are this account's and in the item's category.
  function ownSubcategories(account, item) {
    if (item.subcategories === undefined) return item
    const ids = Array.isArray(item.subcategories) ? [...new Set(item.subcategories)].slice(0, 10) : []
    const kept = ids.filter((id) => account.subcategories.get(id)?.category === item.category)
    return { ...item, subcategories: kept }
  }

  // Checks a sent photo like POST /api/items does: an error Response, or the bytes.
  async function readPhoto(file) {
    if (!file || typeof file === 'string') return json({ error: 'Please send a PNG, WebP or JPEG photo.' }, 400)
    if (file.size > MAX_PHOTO_BYTES) return json({ error: 'That photo is too large (up to 3 MB).' }, 413)
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!PNG.every((byte, index) => bytes[index] === byte)) return json({ error: 'Please send a PNG, WebP or JPEG photo.' }, 400)
    return bytes
  }

  const sameName = (a, b) => a.toLowerCase() === b.toLowerCase()

  async function answer(method, path, init) {
    const account = server.account()
    const [, , kind, rawId, photo] = path.split('/')
    const id = rawId && decodeURIComponent(rawId)
    if (method === 'GET' && kind === 'closet') {
      const closet = {
        items: [...account.items.values()],
        looks: [...account.looks.values()],
        plans: [...account.plans.values()],
        subcategories: [...account.subcategories.values()],
      }
      await server.afterCloset()
      return json(closet)
    }
    if (method === 'GET' && photo) {
      const bytes = account.photos.get(id)
      return bytes ? new Response(bytes, { headers: { 'Content-Type': 'image/png' } }) : json({ error: 'Not found.' }, 404)
    }
    const records = account[kind]
    if (method === 'DELETE') {
      records.delete(id)
      account.photos.delete(id)
      if (kind === 'subcategories') {
        for (const item of account.items.values()) {
          if (item.subcategories?.includes(id)) {
            account.items.set(item.id, { ...item, subcategories: item.subcategories.filter((each) => each !== id) })
          }
        }
      }
      return json({ ok: true })
    }
    if (method === 'PATCH' && kind === 'items') return patchItem(account, id, init.body)
    if (method === 'PATCH' && kind === 'subcategories') {
      const saved = records.get(id)
      if (!saved) return json({ error: 'Not found.' }, 404)
      const name = clip(parse(init.body)?.name, 30)
      if (!name) return json({ error: 'Please give the subcategory a name.' }, 400)
      const taken = [...records.values()].some((each) => each.id !== id && each.category === saved.category && sameName(each.name, name))
      if (taken) return json({ error: 'You already have a subcategory with that name.' }, 409)
      const subcategory = { ...saved, name }
      records.set(id, subcategory)
      return json({ subcategory })
    }
    if (method === 'PATCH') {
      if (!records.has(id)) return json({ error: 'Not found.' }, 404)
      const plan = { ...records.get(id), ...parse(init.body), updatedAt: new Date().toISOString() }
      records.set(id, plan)
      return json({ plan })
    }

    let record = kind === 'items' ? parse(init.body.get('item')) : parse(init.body)
    if (!valid(kind, record)) {
      const what = kind === 'subcategories' ? 'Please send a valid subcategory.' : 'Please send a valid record.'
      return json({ error: what }, 400)
    }
    if (records.has(record.id)) return json({ [WRAPPER[kind]]: records.get(record.id) }, 200)
    if (records.size >= caps[kind]) return json({ error: 'Your closet is full. Remove something to add more.' }, 403)
    if (kind === 'subcategories') {
      record = { id: record.id, category: record.category, name: clip(record.name, 30) }
      const inCategory = [...records.values()].filter((each) => each.category === record.category)
      if (inCategory.length >= MAX_SUBCATEGORIES) {
        return json({ error: 'You can have up to 20 subcategories in each category.' }, 403)
      }
      if (inCategory.some((each) => sameName(each.name, record.name))) {
        return json({ error: 'You already have a subcategory with that name.' }, 409)
      }
    }
    if (kind === 'items') {
      const bytes = await readPhoto(init.body.get('photo'))
      if (bytes instanceof Response) return bytes
      account.photos.set(record.id, bytes)
      record = ownSubcategories(account, record)
    }
    records.set(record.id, record)
    return json({ [WRAPPER[kind]]: record }, 201)
  }

  // PATCH /api/items/:id: only the fields a person can edit change; a photo replaces the old one and
  // gives the item a new photoVersion.
  async function patchItem(account, id, body) {
    const saved = account.items.get(id)
    if (!saved) return json({ error: 'Not found.' }, 404)
    const sent = parse(body.get('item')) || {}
    const file = body.get('photo')
    const fields = file ? ['name', 'category', 'color', 'warmth', 'subcategories', 'backgroundRemoved', 'cropped'] : ['name', 'category', 'color', 'warmth', 'subcategories']
    const changes = Object.fromEntries(fields.filter((field) => field in sent).map((field) => [field, sent[field]]))
    let item = { ...saved, ...changes }
    if (!valid('items', item)) return json({ error: 'Please send a valid piece of clothing.' }, 400)
    item = ownSubcategories(account, item)
    if (file) {
      const bytes = await readPhoto(file)
      if (bytes instanceof Response) return bytes
      account.photos.set(id, bytes)
      // Always newer than the last one, even for two edits in the same millisecond.
      item.photoVersion = Math.max(Date.now(), (saved.photoVersion || 0) + 1)
    }
    account.items.set(id, item)
    return json({ item })
  }

  return server
}
