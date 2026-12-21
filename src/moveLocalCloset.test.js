import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCopy, setOwner } from './closetStore'
import { cropToClothing } from './cropToClothing'
import { forgetMoveOwner, hasLocalCloset, moveLocalCloset, readLocalCloset } from './moveLocalCloset'
import { blobToDataUrl, preparePhoto } from './photoUpload'
import { fakeServer, pngPhoto } from './test-server'

// A stand-in for the phone's storage: idb-keyval backed by a Map. `updates` counts update() calls per key.
const store = vi.hoisted(() => new Map())
const updates = vi.hoisted(() => new Map())
vi.mock('idb-keyval', () => ({
  get: async (key) => store.get(key),
  getMany: async (keys) => keys.map((key) => store.get(key)),
  set: async (key, value) => {
    store.set(key, value)
  },
  update: async (key, change) => {
    updates.set(key, (updates.get(key) || 0) + 1)
    store.set(key, change(store.get(key)))
  },
  del: async (key) => {
    store.delete(key)
  },
  delMany: async (keys) => {
    for (const key of keys) store.delete(key)
  },
}))

// Cropping and preparing need a browser. A prepared photo is a PNG whose bytes end in the image it was made from.
vi.mock('./cropToClothing', async (importOriginal) => ({ ...(await importOriginal()), cropToClothing: vi.fn() }))
vi.mock('./photoUpload', async (importOriginal) => {
  const { fakePreparePhoto } = await import('./test-server')
  const original = await importOriginal()
  return { ...original, preparePhoto: vi.fn(fakePreparePhoto), blobToDataUrl: vi.fn(original.blobToDataUrl) }
})

const photoOf = (image) => blobToDataUrl(pngPhoto(image))

const cutOut = { id: 'item-1', name: 'Shirt', category: 'top', image: 'data:image/webp;base64,CUTOUT', backgroundRemoved: true }
const original = { id: 'item-2', name: 'Jeans', category: 'bottom', image: 'data:image/jpeg;base64,ORIGINAL', backgroundRemoved: false }
const look = { id: 'look-1', itemIds: { type: 'separates', top: 'item-1', bottom: 'item-2', accessories: [] }, aesthetic: 'cozy', weather: 'rain', savedAt: '2026-01-01T00:00:00.000Z' }
const plan = { id: 'plan-1', date: '2026-12-21', occasion: 'Work', notes: '', outfit: look.itemIds, lookId: 'look-1', createdAt: '2026-01-02T00:00:00.000Z' }

function oldCloset() {
  store.set('closet', [cutOut, original])
  store.set('looks', [look])
  store.set('plans', [plan])
}

const OLD_STATE = ['closet', 'looks', 'plans', 'moveProgress', 'moveOwner']
const leftovers = () => OLD_STATE.filter((key) => store.has(key))
const noWait = vi.fn(async () => {})
let server

beforeEach(async () => {
  store.clear()
  updates.clear()
  await setOwner('u1')
  noWait.mockClear()
  vi.mocked(cropToClothing).mockReset()
  vi.mocked(cropToClothing).mockImplementation(async () => 'data:image/webp;base64,CROPPED')
  vi.mocked(preparePhoto).mockClear()
  server = fakeServer()
  vi.stubGlobal('fetch', server.fetch)
})

afterEach(() => vi.unstubAllGlobals())

describe('hasLocalCloset', () => {
  it('is true while any of the old keys is there, even empty', async () => {
    expect(await hasLocalCloset('u1')).toBe(false)
    store.set('plans', [])
    expect(await hasLocalCloset('u1')).toBe(true)
  })

  it('is true only for the account a move started for', async () => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/looks' ? 503 : null)
    await expect(moveLocalCloset('u1', { wait: noWait })).rejects.toThrow()
    expect(store.get('moveOwner')).toBe('u1')
    expect(await hasLocalCloset('u1')).toBe(true)
    expect(await hasLocalCloset('u2')).toBe(false)
  })
})

describe('readLocalCloset', () => {
  it("is null without old data, and otherwise what hasn't moved yet", async () => {
    expect(await readLocalCloset()).toBeNull()
    oldCloset()
    expect(await readLocalCloset()).toEqual({ items: [cutOut, original], looks: [look], plans: [plan] })
    server.fail = (method, path) => (path === '/api/looks' ? 503 : null)
    await expect(moveLocalCloset('u1', { wait: noWait })).rejects.toThrow()
    expect(await readLocalCloset()).toEqual({ items: [], looks: [look], plans: [plan] })
  })
})

describe('moveLocalCloset', () => {
  it('sends items, then looks, then plans with their own ids, puts each in the phone copy, then deletes the old keys', async () => {
    oldCloset()
    const progress = []

    await moveLocalCloset('u1', { onProgress: (done, total) => progress.push([done, total]), wait: noWait })

    expect(server.requests).toEqual([
      ['POST', '/api/items', 201],
      ['POST', '/api/items', 201],
      ['POST', '/api/looks', 201],
      ['POST', '/api/plans', 201],
    ])
    expect(progress).toEqual([[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]])
    expect(leftovers()).toEqual([])
    expect(store.has('unmoved')).toBe(false)
    // Cut-outs are cropped first; kept originals aren't, and are prepared as photos without transparency.
    expect(cropToClothing).toHaveBeenCalledTimes(1)
    expect(preparePhoto.mock.calls).toEqual([
      ['data:image/webp;base64,CROPPED', { transparent: true }],
      [original.image, { transparent: false }],
    ])
    const account = server.account()
    expect(account.items.get('item-1')).toEqual({ ...cutOut, image: undefined, cropped: true })
    expect(account.items.get('item-1')).not.toHaveProperty('image')
    expect(account.looks.get('look-1')).toEqual({ ...look, itemIds: { ...look.itemIds, dress: null, shoes: null } })
    expect(account.plans.get('plan-1')).toMatchObject({ id: 'plan-1', date: '2026-12-21', lookId: 'look-1' })
    // The phone copy already has everything, photos included, so the first sync downloads nothing.
    expect(store.get('closet:u1')).toEqual([
      { ...account.items.get('item-1'), image: await photoOf('data:image/webp;base64,CROPPED') },
      { ...account.items.get('item-2'), image: await photoOf(original.image) },
    ])
    expect(store.get('looks:u1')).toEqual([account.looks.get('look-1')])
    expect(store.get('plans:u1')).toEqual([account.plans.get('plan-1')])
  })

  it('keeps the photo as it is when cropping fails', async () => {
    store.set('closet', [cutOut])
    vi.mocked(cropToClothing).mockRejectedValue(new Error('Nothing visible in the photo.'))
    await moveLocalCloset('u1', { wait: noWait })
    expect(preparePhoto).toHaveBeenCalledWith(cutOut.image, { transparent: true })
    expect(server.account().items.get('item-1')).not.toHaveProperty('cropped')
  })

  it('makes every id a string', async () => {
    store.set('closet', [{ ...cutOut, id: 7, cropped: true }])
    store.set('looks', [{ ...look, id: 8, itemIds: { top: 7, accessories: [9] } }])
    store.set('plans', [{ ...plan, id: 10, outfit: { type: 'dress', dress: 11 }, lookId: 8 }])
    await moveLocalCloset('u1', { wait: noWait })
    const account = server.account()
    expect([...account.items.keys(), ...account.looks.keys(), ...account.plans.keys()]).toEqual(['7', '8', '10'])
    expect(account.looks.get('8').itemIds).toEqual({ type: 'separates', top: '7', bottom: null, dress: null, shoes: null, accessories: ['9'] })
    expect(account.plans.get('10')).toMatchObject({ outfit: { type: 'dress', dress: '11' }, lookId: '8' })
    expect(store.has('unmoved')).toBe(false)
  })

  it('waits 10 s after a 429 and tries again', async () => {
    store.set('looks', [look])
    let limited = 2
    server.fail = () => (limited-- > 0 ? 429 : null)
    await moveLocalCloset('u1', { wait: noWait })
    expect(noWait.mock.calls).toEqual([[10_000], [10_000]])
    expect(server.requests.map(([, , status]) => status)).toEqual([429, 429, 201])
    expect(leftovers()).toEqual([])
  })

  it('keeps what the account refuses for good under unmoved, and moves the rest', async () => {
    const noPhoto = { id: 'item-3', name: 'Scarf', category: 'accessory' }
    const broken = { ...cutOut, id: 'item-4', image: 'data:image/png;base64,BROKEN', cropped: true }
    const badCategory = { ...original, id: 'item-5', category: 'hat' }
    const badId = { ...look, id: 'look/2' }
    const badDate = { ...plan, id: 'plan-2', date: '2026-02-31' }
    store.set('closet', [noPhoto, cutOut, broken, badCategory])
    store.set('looks', [badId, look])
    store.set('plans', [badDate, plan])
    const progress = []

    await moveLocalCloset('u1', { onProgress: (done, total) => progress.push([done, total]), wait: noWait })

    expect(store.get('unmoved')).toEqual({ items: [noPhoto, broken, badCategory], looks: [badId], plans: [badDate] })
    const account = server.account()
    expect([...account.items.keys(), ...account.looks.keys(), ...account.plans.keys()]).toEqual(['item-1', 'look-1', 'plan-1'])
    expect(store.get('closet:u1').map((item) => item.id)).toEqual(['item-1'])
    expect(progress.at(-1)).toEqual([8, 8])
    expect(leftovers()).toEqual([])
  })

  it('keeps a piece for a full closet (403) under unmoved', async () => {
    server = fakeServer({ caps: { items: 1, looks: 1000, plans: 2000 } })
    vi.stubGlobal('fetch', server.fetch)
    store.set('closet', [cutOut, original])
    await moveLocalCloset('u1', { wait: noWait })
    expect(server.requests.map(([, , status]) => status)).toEqual([201, 403])
    expect(store.get('unmoved')).toEqual({ items: [original], looks: [], plans: [] })
  })

  it.each([
    ['server trouble', 503],
    ['no connection', 'offline'],
  ])('stops on %s, and the next call carries on from there', async (_, failure) => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/looks' ? failure : null)
    await expect(moveLocalCloset('u1', { wait: noWait })).rejects.toThrow()
    expect(server.requests.map(([, path, status]) => [path, status])).toEqual(
      [['/api/items', 201], ['/api/items', 201], ...(failure === 'offline' ? [] : [['/api/looks', 503]])]
    )
    expect(leftovers()).toEqual(OLD_STATE)
    expect(store.get('moveProgress')).toEqual({ closet: 2 })
    expect(store.get('closet:u1')).toHaveLength(2)

    server.fail = () => null
    server.requests.length = 0
    const progress = []
    await moveLocalCloset('u1', { onProgress: (done, total) => progress.push([done, total]), wait: noWait })
    expect(server.requests).toEqual([['POST', '/api/looks', 201], ['POST', '/api/plans', 201]])
    expect(progress).toEqual([[2, 4], [3, 4], [4, 4]])
    expect(leftovers()).toEqual([])
    expect(store.has('unmoved')).toBe(false)
  })

  it('a record sent again after an interruption counts as done (200), without a duplicate in the copy', async () => {
    oldCloset()
    // The server saved these, but the phone stopped before noting it.
    await moveLocalCloset('u1', { wait: noWait })
    oldCloset()
    server.requests.length = 0
    await moveLocalCloset('u1', { wait: noWait })
    expect(server.requests.map(([, , status]) => status)).toEqual([200, 200, 200, 200])
    expect(store.get('closet:u1')).toHaveLength(2)
    expect(store.get('looks:u1')).toHaveLength(1)
  })

  it('writes moved records to the phone copy 10 at a time, not once per piece', async () => {
    store.set('closet', Array.from({ length: 25 }, (_, index) => ({ ...cutOut, id: `item-${index}`, cropped: true })))
    await moveLocalCloset('u1', { wait: noWait })
    expect(updates.get('closet:u1')).toBe(3)
    expect(store.get('closet:u1').map((item) => item.id)).toEqual(Array.from({ length: 25 }, (_, index) => `item-${index}`))
  })

  it('writes what moved to the copy before stopping, too', async () => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/plans' ? 503 : null)
    await expect(moveLocalCloset('u1', { wait: noWait })).rejects.toThrow()
    expect(store.get('closet:u1')).toHaveLength(2)
    expect(store.get('looks:u1')).toHaveLength(1)
  })

  it.each([
    ['signs out', () => clearCopy('u1')],
    ['switches to another account', () => setOwner('u2')],
  ])('stops, sending nothing more, when the person %s during a 429 wait', async (_, change) => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/looks' ? 429 : null)
    const wait = vi.fn(change)

    const error = await moveLocalCloset('u1', { wait }).catch((caught) => caught)

    expect(error.stopped).toBe(true)
    expect(wait).toHaveBeenCalledTimes(1)
    expect(server.requests.map(([, path, status]) => [path, status])).toEqual([['/api/items', 201], ['/api/items', 201], ['/api/looks', 429]])
    expect(store.has('unmoved')).toBe(false)
    expect(store.get('moveProgress')).toEqual({ closet: 2 })
    expect(store.has('looks:u2')).toBe(false)
  })

  it('stops before the next record once another account is open', async () => {
    oldCloset()
    server.fail = (method, path) => {
      if (path === '/api/items') setOwner('u2')
      return null
    }
    await expect(moveLocalCloset('u1', { wait: noWait })).rejects.toMatchObject({ stopped: true })
    expect(server.requests).toHaveLength(1)
    expect(store.has('unmoved')).toBe(false)
  })

  it("sends the photo as it is when it can't be prepared but the server takes it that way", async () => {
    const photo = await photoOf('KEPT')
    const keptOriginal = { ...original, image: photo }
    store.set('closet', [keptOriginal])
    vi.mocked(preparePhoto).mockRejectedValueOnce(new Error('No canvas to draw the photo on.'))

    await moveLocalCloset('u1', { wait: noWait })

    expect(server.requests).toEqual([['POST', '/api/items', 201]])
    expect(await blobToDataUrl(new Blob([server.account().photos.get('item-2')], { type: 'image/png' }))).toBe(photo)
    expect(store.get('closet:u1')[0].image).toBe(photo)
    expect(store.has('unmoved')).toBe(false)
  })

  it('counts a record the account already has as moved even if its photo then fails to copy, so the sync fetches it', async () => {
    store.set('closet', [{ ...cutOut, cropped: true }])
    vi.mocked(blobToDataUrl).mockRejectedValueOnce(new Error('Out of memory.'))
    await moveLocalCloset('u1', { wait: noWait })
    expect(server.account().items.has('item-1')).toBe(true)
    expect(store.has('unmoved')).toBe(false)
    expect(store.get('closet:u1')).toEqual([{ ...server.account().items.get('item-1'), image: '' }])
  })

  it('forgetMoveOwner lets the next account carry on a move started for a deleted one', async () => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/looks' ? 503 : null)
    await expect(moveLocalCloset('u1', { wait: noWait })).rejects.toThrow()
    expect(await hasLocalCloset('u2')).toBe(false)
    await forgetMoveOwner('u2')
    expect(await hasLocalCloset('u2')).toBe(false)
    await forgetMoveOwner('u1')
    expect(await hasLocalCloset('u2')).toBe(true)
    expect(store.get('moveProgress')).toEqual({ closet: 2 })
  })

  it('runs one move at a time: a second call joins the first and follows its progress', async () => {
    oldCloset()
    const first = []
    const second = []
    const one = moveLocalCloset('u1', { onProgress: (done, total) => first.push([done, total]), wait: noWait })
    const two = moveLocalCloset('u1', { onProgress: (done, total) => second.push([done, total]), wait: noWait })
    expect(two).toBe(one)
    await Promise.all([one, two])
    expect(server.requests).toHaveLength(4)
    expect(second.at(-1)).toEqual([4, 4])
  })
})
