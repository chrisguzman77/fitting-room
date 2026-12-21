// Test helpers (not used by the app): a stand-in for the closet API in worker/closet.ts, and for preparePhoto.
// The server refuses what the real one refuses: a non-object, a bad id, an item without a valid category or
// a PNG/WebP/JPEG photo, or a plan without a real date (400); a full closet (403); a photo over 3 MB (413).
// Creating an id that is already there answers 200 with the saved record.

const ID = /^[A-Za-z0-9_.:-]{1,100}$/
const CATEGORIES = ['top', 'bottom', 'dress', 'shoes', 'accessory']
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const MAX_PHOTO_BYTES = 3 * 1024 * 1024
const WRAPPER = { items: 'item', looks: 'look', plans: 'plan' }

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

function valid(kind, record) {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return false
  if (typeof record.id !== 'string' || !ID.test(record.id)) return false
  if (kind === 'items') return CATEGORIES.includes(record.category)
  if (kind === 'plans') return realDate(record.date)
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
        accounts.set(userId, { items: new Map(), looks: new Map(), plans: new Map(), photos: new Map() })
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

  async function answer(method, path, init) {
    const account = server.account()
    const [, , kind, rawId, photo] = path.split('/')
    const id = rawId && decodeURIComponent(rawId)
    if (method === 'GET' && kind === 'closet') {
      const closet = { items: [...account.items.values()], looks: [...account.looks.values()], plans: [...account.plans.values()] }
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
      return json({ ok: true })
    }
    if (method === 'PATCH') {
      if (!records.has(id)) return json({ error: 'Not found.' }, 404)
      const plan = { ...records.get(id), ...parse(init.body), updatedAt: new Date().toISOString() }
      records.set(id, plan)
      return json({ plan })
    }

    const record = kind === 'items' ? parse(init.body.get('item')) : parse(init.body)
    if (!valid(kind, record)) return json({ error: 'Please send a valid record.' }, 400)
    if (records.has(record.id)) return json({ [WRAPPER[kind]]: records.get(record.id) }, 200)
    if (records.size >= caps[kind]) return json({ error: 'Your closet is full. Remove something to add more.' }, 403)
    if (kind === 'items') {
      const file = init.body.get('photo')
      if (!file || typeof file === 'string') return json({ error: 'Please send a PNG, WebP or JPEG photo.' }, 400)
      if (file.size > MAX_PHOTO_BYTES) return json({ error: 'That photo is too large (up to 3 MB).' }, 413)
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!PNG.every((byte, index) => bytes[index] === byte)) return json({ error: 'Please send a PNG, WebP or JPEG photo.' }, 400)
      account.photos.set(record.id, bytes)
    }
    records.set(record.id, record)
    return json({ [WRAPPER[kind]]: record }, 201)
  }

  return server
}
