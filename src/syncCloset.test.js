import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { patchItem } from './api/closet'
import {
  addItem,
  addPlan,
  addSubcategory,
  clearCopy,
  readCopy,
  removeSubcategory,
  renameSubcategory,
  setOwner,
  updateItem,
  writeCopy,
} from './closetStore'
import { blobToDataUrl } from './photoUpload'
import { syncCloset } from './syncCloset'
import { fakeServer, pngPhoto } from './test-server'

// A stand-in for the phone's storage: idb-keyval backed by a Map. `copyWrites` counts whole-copy writes.
const store = vi.hoisted(() => new Map())
const copyWrites = vi.hoisted(() => ({ count: 0 }))
vi.mock('idb-keyval', () => ({
  get: async (key) => store.get(key),
  getMany: async (keys) => keys.map((key) => store.get(key)),
  set: async (key, value) => {
    store.set(key, value)
  },
  setMany: async (entries) => {
    copyWrites.count += 1
    for (const [key, value] of entries) store.set(key, value)
  },
  update: async (key, change) => {
    store.set(key, change(store.get(key)))
  },
  delMany: async (keys) => {
    for (const key of keys) store.delete(key)
  },
}))

// Preparing a photo needs a browser.
vi.mock('./photoUpload', async (importOriginal) => {
  const { fakePreparePhoto } = await import('./test-server')
  return { ...(await importOriginal()), preparePhoto: vi.fn(fakePreparePhoto) }
})

let server

// Puts a piece in the account with a photo whose bytes end in `text`.
async function addToAccount(id, text = id) {
  const account = server.account()
  account.items.set(id, { id, name: id, category: 'top' })
  account.photos.set(id, new Uint8Array(await pngPhoto(text).arrayBuffer()))
}

const photoOf = (text) => blobToDataUrl(pngPhoto(text))
const photoRequests = () => server.requests.map(([, path]) => path).filter((path) => path.endsWith('/photo'))

beforeEach(async () => {
  store.clear()
  copyWrites.count = 0
  await setOwner('u1')
  server = fakeServer()
  vi.stubGlobal('fetch', server.fetch)
})

afterEach(() => vi.unstubAllGlobals())

describe('syncCloset', () => {
  it('keeps the photos the phone has, downloads only the missing ones, and writes the copy', async () => {
    await writeCopy('u1', { items: [{ id: 'a', name: 'Old name', image: 'data:image/webp;base64,KEPT' }, { id: 'gone', image: 'x' }], looks: [], plans: [], subcategories: [] })
    await addToAccount('a')
    await addToAccount('b')
    server.account().plans.set('p1', { id: 'p1', date: '2026-12-21' })

    const closet = await syncCloset('u1')

    expect(closet).toEqual({
      items: [
        { id: 'a', name: 'a', category: 'top', image: 'data:image/webp;base64,KEPT' },
        { id: 'b', name: 'b', category: 'top', image: await photoOf('b') },
      ],
      looks: [],
      plans: [{ id: 'p1', date: '2026-12-21' }],
      subcategories: [],
    })
    expect(photoRequests()).toEqual(['/api/items/b/photo'])
    expect(await readCopy()).toEqual(closet)
  })

  it("brings the account's subcategories into the copy, and rewrites the copy when they change", async () => {
    const work = { id: 'subcat-work', category: 'top', name: 'Work' }
    server.account().subcategories.set(work.id, work)
    await addToAccount('a')

    expect((await syncCloset('u1')).subcategories).toEqual([work])
    expect((await readCopy()).subcategories).toEqual([work])
    expect(copyWrites.count).toBe(1)

    server.account().subcategories.set(work.id, { ...work, name: 'Office' })
    expect((await syncCloset('u1')).subcategories).toEqual([{ ...work, name: 'Office' }])
    expect((await readCopy()).subcategories).toEqual([{ ...work, name: 'Office' }])
    expect(copyWrites.count).toBe(2)
  })

  it('downloads a photo again when its photoVersion changed, and keeps it while the version is the same', async () => {
    await addToAccount('a', 'first')
    await addToAccount('b')
    await syncCloset('u1')
    expect((await readCopy()).items[0].image).toBe(await photoOf('first'))

    // Another device changed a's photo.
    const account = server.account()
    account.items.set('a', { ...account.items.get('a'), photoVersion: 1766300000000 })
    account.photos.set('a', new Uint8Array(await pngPhoto('second').arrayBuffer()))
    server.requests.length = 0

    const closet = await syncCloset('u1')
    expect(closet.items.map((item) => item.image)).toEqual([await photoOf('second'), await photoOf('b')])
    expect(photoRequests()).toEqual(['/api/items/a/photo'])
    expect((await readCopy()).items[0]).toMatchObject({ photoVersion: 1766300000000, image: await photoOf('second') })

    server.requests.length = 0
    await syncCloset('u1')
    expect(photoRequests()).toEqual([])
  })

  it('subcategory changes made on this phone leave the copy as the account has it', async () => {
    await addToAccount('a')
    await syncCloset('u1')

    const work = await addSubcategory({ category: 'top', name: 'Work' })
    const black = await addSubcategory({ category: 'top', name: 'Black' })
    const party = await addSubcategory({ category: 'dress', name: 'Going out' })
    await expect(addSubcategory({ category: 'top', name: ' work ' })).rejects.toMatchObject({
      status: 409,
      message: 'You already have a subcategory with that name.',
    })
    // Ids that aren't this category's are dropped by the server, and the copy gets what it kept.
    await updateItem('a', { subcategories: [work.id, black.id, party.id, 'subcat-unknown'] })
    expect((await readCopy()).items[0].subcategories).toEqual([work.id, black.id])
    await renameSubcategory(work.id, 'Office')
    await removeSubcategory(black.id)
    const writesBefore = copyWrites.count

    const closet = await syncCloset('u1')

    expect(closet.subcategories).toEqual([{ ...work, name: 'Office' }, party])
    expect(closet.items[0].subcategories).toEqual([work.id])
    // Nothing differed, so the sync had nothing to write.
    expect(copyWrites.count).toBe(writesBefore)
  })

  it('keeps the photo an edit on this phone put in the copy, without downloading it', async () => {
    await addToAccount('a', 'first')
    await syncCloset('u1')

    const saved = await updateItem('a', { name: 'Blazer', backgroundRemoved: false, cropped: false }, 'data:image/jpeg;base64,NEW')
    expect(saved.photoVersion).toBeGreaterThan(0)
    server.requests.length = 0

    const closet = await syncCloset('u1')
    expect(photoRequests()).toEqual([])
    expect(closet.items[0]).toMatchObject({ name: 'Blazer', photoVersion: saved.photoVersion, image: saved.image })
    // The account has the same photo the copy shows.
    expect(await blobToDataUrl(new Blob([server.account().photos.get('a')], { type: 'image/png' }))).toBe(saved.image)
  })

  it("downloads another device's new photo after an edit here without one, which brought its newer photoVersion", async () => {
    await addToAccount('a', 'old')
    await syncCloset('u1')

    // Another device replaces the photo; this phone doesn't sync in between.
    await patchItem('a', { name: 'a', backgroundRemoved: false, cropped: false }, pngPhoto('new'))
    // This phone edits the piece without a new photo.
    const saved = await updateItem('a', { name: 'Blazer', category: 'top', color: '', warmth: 'medium', subcategories: [] })
    expect(saved.photoVersion).toBeGreaterThan(0)
    const afterEdit = (await readCopy()).items[0]
    expect(afterEdit).toMatchObject({ name: 'Blazer', photoVersion: saved.photoVersion, image: await photoOf('old') })
    expect(afterEdit.imageVersion).toBeUndefined()
    server.requests.length = 0

    const closet = await syncCloset('u1')
    expect(photoRequests()).toEqual(['/api/items/a/photo'])
    expect(closet.items[0]).toMatchObject({ name: 'Blazer', image: await photoOf('new'), imageVersion: saved.photoVersion })
    expect(await readCopy()).toEqual(closet)

    server.requests.length = 0
    await syncCloset('u1')
    expect(photoRequests()).toEqual([])
  })

  it('downloads once a photo a copy holds without saying which (written by an older build), then keeps it', async () => {
    await addToAccount('a', 'new')
    await addToAccount('b')
    const account = server.account()
    account.items.set('a', { ...account.items.get('a'), photoVersion: 5000 })
    // An older build reused photos by id, so it wrote the new photoVersion next to the old photo.
    await writeCopy('u1', {
      items: [
        { id: 'a', name: 'a', category: 'top', photoVersion: 5000, image: await photoOf('old') },
        { id: 'b', name: 'b', category: 'top', image: await photoOf('b') },
      ],
      looks: [],
      plans: [],
      subcategories: [],
    })

    const closet = await syncCloset('u1')
    expect(photoRequests()).toEqual(['/api/items/a/photo'])
    expect(closet.items.map((item) => item.image)).toEqual([await photoOf('new'), await photoOf('b')])
    expect((await readCopy()).items[0]).toMatchObject({ photoVersion: 5000, imageVersion: 5000 })

    server.requests.length = 0
    const writesBefore = copyWrites.count
    await syncCloset('u1')
    expect(photoRequests()).toEqual([])
    expect(copyWrites.count).toBe(writesBefore)
  })

  it('never downloads again a photo never changed, or one added on this phone', async () => {
    await addToAccount('a')
    await syncCloset('u1')
    await addItem({ name: 'Skirt', category: 'bottom', color: '', warmth: 'medium', tags: [], subcategories: [], image: 'data:image/png;base64,SKIRT', backgroundRemoved: true })
    server.requests.length = 0

    await syncCloset('u1')
    await syncCloset('u1')
    expect(photoRequests()).toEqual([])
    expect((await readCopy()).items.every((item) => item.image && item.imageVersion === undefined)).toBe(true)
  })

  it("leaves a photo that couldn't download empty, and tries it again next time", async () => {
    await addToAccount('a')
    await addToAccount('b')
    server.fail = (method, path) => (path === '/api/items/b/photo' ? 500 : null)
    expect((await syncCloset('u1')).items.map((item) => item.image)).toEqual([await photoOf('a'), ''])

    server.fail = () => null
    server.requests.length = 0
    expect((await syncCloset('u1')).items.map((item) => item.image)).toEqual([await photoOf('a'), await photoOf('b')])
    expect(photoRequests()).toEqual(['/api/items/b/photo'])
  })

  it('downloads 4 photos at a time', async () => {
    for (let index = 0; index < 10; index += 1) await addToAccount(`i${index}`)
    let running = 0
    let most = 0
    const answer = server.fetch
    vi.stubGlobal('fetch', async (path, init) => {
      if (!path.endsWith('/photo')) return answer(path, init)
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 1))
      running -= 1
      return answer(path, init)
    })
    await syncCloset('u1')
    expect(photoRequests()).toHaveLength(10)
    expect(most).toBe(4)
  })

  it("throws and leaves the copy alone when the account can't be read", async () => {
    await writeCopy('u1', { items: [{ id: 'a', image: 'x' }], looks: [], plans: [], subcategories: [] })
    server.fail = () => 500
    await expect(syncCloset('u1')).rejects.toThrow()
    expect(await readCopy()).toEqual({ items: [{ id: 'a', image: 'x' }], looks: [], plans: [], subcategories: [] })
  })

  it('reads the account again when a change lands while it runs, without downloading photos twice', async () => {
    await addToAccount('a')
    let first = true
    server.afterCloset = async () => {
      if (!first) return
      first = false
      await addPlan({ date: '2026-12-22', occasion: 'Work', notes: '', outfit: null })
    }

    const closet = await syncCloset('u1')

    expect(closet.plans).toHaveLength(1)
    expect(closet.plans[0]).toMatchObject({ date: '2026-12-22', occasion: 'Work' })
    expect((await readCopy()).plans).toEqual(closet.plans)
    expect(server.requests.filter(([, path]) => path === '/api/closet')).toHaveLength(2)
    expect(photoRequests()).toEqual(['/api/items/a/photo'])
  })

  it('runs one sync per account at a time: a second call shares it', async () => {
    await addToAccount('a')
    const one = syncCloset('u1')
    const two = syncCloset('u1')
    expect(two).toBe(one)
    await Promise.all([one, two])
    expect(server.requests.filter(([, path]) => path === '/api/closet')).toHaveLength(1)

    await syncCloset('u1')
    expect(server.requests.filter(([, path]) => path === '/api/closet')).toHaveLength(2)
  })

  it('gives up after reading the account 3 times while it keeps changing, without writing the copy', async () => {
    await writeCopy('u1', { items: [], looks: [], plans: [], subcategories: [] })
    server.afterCloset = () => addPlan({ date: '2026-12-22', occasion: 'Work', notes: '', outfit: null })

    await expect(syncCloset('u1')).rejects.toThrow()

    expect(server.requests.filter(([, path]) => path === '/api/closet')).toHaveLength(3)
    // Only the three changes themselves reached the copy.
    expect((await readCopy()).plans).toHaveLength(3)
  })

  it('stops downloading photos once another account, or none, is open', async () => {
    for (let index = 0; index < 10; index += 1) await addToAccount(`i${index}`)
    server.fail = (method, path) => {
      if (path.endsWith('/photo')) clearCopy('u1')
      return null
    }

    await expect(syncCloset('u1')).rejects.toMatchObject({ stopped: true })

    expect(photoRequests()).toHaveLength(1)
    expect(store.has('closet:u1')).toBe(false)
  })

  it('only rewrites the copy when something changed', async () => {
    await addToAccount('a')
    await syncCloset('u1')
    expect(copyWrites.count).toBe(1)

    await syncCloset('u1')
    expect(copyWrites.count).toBe(1)

    server.account().looks.set('l1', { id: 'l1', aesthetic: 'cozy' })
    await syncCloset('u1')
    expect(copyWrites.count).toBe(2)

    // Which photos the phone has counts as a change too.
    await addToAccount('b')
    server.fail = (method, path) => (path.endsWith('/photo') ? 503 : null)
    await syncCloset('u1')
    expect(copyWrites.count).toBe(3)
    server.fail = () => null
    await syncCloset('u1')
    expect(copyWrites.count).toBe(4)
    expect((await readCopy()).items.every((item) => item.image)).toBe(true)
  })
})
