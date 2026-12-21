import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addItem,
  addPlan,
  addSubcategory,
  clearCopy,
  currentOwner,
  getLastUser,
  pendingId,
  putInCopy,
  readCopy,
  removeItem,
  removeLook,
  removePlan,
  removeSubcategory,
  renameSubcategory,
  saveLook,
  setOwner,
  updateItem,
  updatePlan,
  writeCopy,
  writeCount,
} from './closetStore'
import { preparePhoto } from './photoUpload'

// A stand-in for the phone's storage: idb-keyval backed by a Map. `events` records the order of
// server requests and copy writes.
const store = vi.hoisted(() => new Map())
const events = vi.hoisted(() => [])
vi.mock('idb-keyval', () => ({
  get: async (key) => store.get(key),
  getMany: async (keys) => keys.map((key) => store.get(key)),
  set: async (key, value) => {
    store.set(key, value)
  },
  setMany: async (entries) => {
    events.push('copy')
    for (const [key, value] of entries) store.set(key, value)
  },
  update: async (key, change) => {
    events.push('copy')
    store.set(key, change(store.get(key)))
  },
  delMany: async (keys) => {
    for (const key of keys) store.delete(key)
  },
}))

// The canvas work needs a browser, so the prepared photo is a fixed small PNG.
const PREPARED = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
vi.mock('./photoUpload', async (importOriginal) => ({
  ...(await importOriginal()),
  preparePhoto: vi.fn(async () => new Blob([PREPARED], { type: 'image/png' })),
}))

// The server: answers each request with handler(path, init).
function server(handler) {
  const fetchMock = vi.fn(async (path, init = {}) => {
    events.push('server')
    return handler(path, init)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

const failing = () => json({ error: 'Something broke.' }, 500)

beforeEach(async () => {
  store.clear()
  events.length = 0
  await setOwner('u1')
  store.clear()
  vi.mocked(preparePhoto).mockClear()
})

afterEach(() => vi.unstubAllGlobals())

describe('the phone copy', () => {
  it('is kept per account, and remembers whose it was', async () => {
    await setOwner('u2')
    expect(await getLastUser()).toBe('u2')
    expect(await readCopy()).toBeNull()

    const work = { id: 'subcat-1', category: 'top', name: 'Work' }
    await writeCopy('u2', { items: [{ id: 'a' }], looks: [], plans: [{ id: 'p' }], subcategories: [work] })
    expect(store.get('closet:u2')).toEqual([{ id: 'a' }])
    expect(store.get('looks:u2')).toEqual([])
    expect(store.get('plans:u2')).toEqual([{ id: 'p' }])
    expect(store.get('subcategories:u2')).toEqual([work])
    expect(await readCopy()).toEqual({ items: [{ id: 'a' }], looks: [], plans: [{ id: 'p' }], subcategories: [work] })
  })

  it('reads a copy from before subcategories as having none', async () => {
    store.set('closet:u1', [{ id: 'a' }])
    expect(await readCopy()).toEqual({ items: [{ id: 'a' }], looks: [], plans: [], subcategories: [] })
  })

  it("isn't written for anyone but the owner", async () => {
    await writeCopy('u2', { items: [{ id: 'a' }], looks: [], plans: [], subcategories: [] })
    expect(store.has('closet:u2')).toBe(false)
  })

  it("clearCopy deletes that account's copy and lastUser, and nothing else", async () => {
    await setOwner('u1')
    await writeCopy('u1', { items: [{ id: 'a' }], looks: [{ id: 'l' }], plans: [], subcategories: [{ id: 's' }] })
    store.set('closet:u9', [{ id: 'z' }])
    store.set('subcategories:u9', [{ id: 'y' }])
    store.set('closet', [{ id: 'old' }])

    await clearCopy('u1')

    expect([...store.keys()].sort()).toEqual(['closet', 'closet:u9', 'subcategories:u9'])
    expect(await readCopy()).toBeNull()
    // Nothing reopens it until an owner is set again.
    await writeCopy('u1', { items: [{ id: 'a' }], looks: [], plans: [], subcategories: [] })
    expect(store.has('closet:u1')).toBe(false)
  })

  it('clearCopy keeps lastUser when it is someone else', async () => {
    await setOwner('u2')
    await clearCopy('u1')
    expect(await getLastUser()).toBe('u2')
  })

  it('putInCopy adds records in one write, replacing any with the same id in place', async () => {
    await putInCopy('u1', 'looks', [{ id: 'l1', aesthetic: 'cozy' }, { id: 'l2' }])
    events.length = 0
    await putInCopy('u1', 'looks', [{ id: 'l3' }, { id: 'l1', aesthetic: 'chic' }])
    expect(events).toEqual(['copy'])
    expect(store.get('looks:u1')).toEqual([{ id: 'l1', aesthetic: 'chic' }, { id: 'l2' }, { id: 'l3' }])
  })

  it('currentOwner is whose copy is open, and nobody after clearCopy', async () => {
    await setOwner('u2')
    expect(currentOwner()).toBe('u2')
    await clearCopy('u2')
    expect(currentOwner()).toBeNull()
  })

  it('with nobody signed in, a change that reached the server leaves no copy behind', async () => {
    await clearCopy('u1')
    server((path, init) => json({ look: JSON.parse(init.body) }, 201))
    await saveLook({ aesthetic: 'cozy' })
    expect([...store.keys()]).toEqual([])
  })
})

describe('writeCount', () => {
  it('goes up once for every change that reached the server, and not for a failed one', async () => {
    const before = writeCount()
    server((path, init) => (init.method === 'DELETE' ? json({ ok: true }) : json({ plan: JSON.parse(init.body) }, 201)))
    await addPlan({ date: '2026-12-21' })
    await removePlan('p1')
    expect(writeCount()).toBe(before + 2)
    server(failing)
    await expect(removeLook('l1')).rejects.toThrow()
    expect(writeCount()).toBe(before + 2)
  })
})

describe('addItem', () => {
  const item = { name: 'Shirt', category: 'top', image: 'data:image/webp;base64,BIG', backgroundRemoved: true, cropped: true }

  it('saves to the account first with a new id and the prepared photo, then to the copy', async () => {
    const fetchMock = server((path, init) => json({ item: { ...JSON.parse(init.body.get('item')), color: '' } }, 201))

    const saved = await addItem(item)

    expect(saved.id).toMatch(/^item-./)
    expect(saved.image).toBe('data:image/png;base64,iVBORw==')
    expect(saved).toMatchObject({ name: 'Shirt', category: 'top', color: '' })
    expect(preparePhoto).toHaveBeenCalledWith('data:image/webp;base64,BIG', { transparent: true })
    const [path, init] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/items')
    expect(JSON.parse(init.body.get('item')).id).toBe(saved.id)
    expect([...new Uint8Array(await init.body.get('photo').arrayBuffer())]).toEqual([...PREPARED])
    expect(events).toEqual(['server', 'copy'])
    expect(store.get('closet:u1')).toEqual([saved])
  })

  it('uses the id it is given, so a retry after a lost answer sends the same one', async () => {
    const fetchMock = server((path, init) => json({ item: JSON.parse(init.body.get('item')) }, 201))
    await addItem({ ...item, id: 'item-keep' })
    await addItem({ ...item, id: 'item-keep' })
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body.get('item')).id)).toEqual(['item-keep', 'item-keep'])
  })

  it('shrinks a kept original', async () => {
    server((path, init) => json({ item: JSON.parse(init.body.get('item')) }, 201))
    await addItem({ ...item, backgroundRemoved: false })
    expect(preparePhoto).toHaveBeenCalledWith(item.image, { transparent: false })
  })

  it("doesn't touch the copy when the server fails or can't be reached", async () => {
    server(failing)
    await expect(addItem(item)).rejects.toThrow('Something broke.')
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Load failed')
    })
    await expect(addItem(item)).rejects.toMatchObject({ offline: true })
    expect(store.has('closet:u1')).toBe(false)
  })

  it("doesn't bring back a copy that was cleared while it was saving", async () => {
    let answer
    server(() => new Promise((resolve) => (answer = resolve)))
    const saving = addItem(item)
    await vi.waitFor(() => expect(answer).toBeDefined())
    await clearCopy('u1')
    answer(json({ item: { id: 'item-1', category: 'top' } }, 201))
    await saving
    expect(store.has('closet:u1')).toBe(false)
  })
})

describe('updateItem', () => {
  const shirt = { id: 'a', name: 'Shirt', category: 'top', color: 'white', image: 'data:image/png;base64,OLD', subcategories: [] }

  it('without a photo sends only the changes and keeps the current photo in the copy', async () => {
    store.set('closet:u1', [shirt, { id: 'b', name: 'Jeans' }])
    const fromServer = { id: 'a', name: 'Blouse', category: 'top', color: 'white', tags: [], subcategories: ['subcat-1'] }
    const fetchMock = server(() => json({ item: fromServer }))

    const saved = await updateItem('a', { name: 'Blouse', subcategories: ['subcat-1'] })

    expect(saved).toEqual(fromServer)
    expect(saved).not.toHaveProperty('image')
    expect(preparePhoto).not.toHaveBeenCalled()
    const [path, init] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/items/a')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body.get('item'))).toEqual({ name: 'Blouse', subcategories: ['subcat-1'] })
    expect(init.body.has('photo')).toBe(false)
    expect(events).toEqual(['server', 'copy'])
    expect(store.get('closet:u1')).toEqual([{ ...fromServer, image: 'data:image/png;base64,OLD' }, { id: 'b', name: 'Jeans' }])
  })

  it('with a photo prepares and sends it, and the copy gets the photo as uploaded', async () => {
    store.set('closet:u1', [shirt])
    const fromServer = { id: 'a', name: 'Shirt', category: 'top', backgroundRemoved: false, photoVersion: 1766300000000 }
    const fetchMock = server(() => json({ item: fromServer }))

    const saved = await updateItem('a', { name: 'Shirt', backgroundRemoved: false, cropped: false }, 'data:image/jpeg;base64,NEW')

    expect(preparePhoto).toHaveBeenCalledWith('data:image/jpeg;base64,NEW', { transparent: false })
    const [, init] = fetchMock.mock.calls[0]
    expect([...new Uint8Array(await init.body.get('photo').arrayBuffer())]).toEqual([...PREPARED])
    expect(saved).toEqual({ ...fromServer, image: 'data:image/png;base64,iVBORw==' })
    // The copy notes that its photo is the one with this photoVersion.
    expect(store.get('closet:u1')).toEqual([{ ...saved, imageVersion: 1766300000000 }])
  })

  it("without a photo keeps the copy's own imageVersion, even when another device's newer photoVersion comes back", async () => {
    store.set('closet:u1', [{ ...shirt, photoVersion: 1000, imageVersion: 1000 }])
    const fromServer = { id: 'a', name: 'Blouse', category: 'top', photoVersion: 2000 }
    const fetchMock = server(() => json({ item: fromServer }))

    const saved = await updateItem('a', { name: 'Blouse' })

    expect(saved).toEqual(fromServer)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body.get('item'))).toEqual({ name: 'Blouse' })
    expect(store.get('closet:u1')).toEqual([{ ...fromServer, image: 'data:image/png;base64,OLD', imageVersion: 1000 }])
  })

  it('prepares a cut-out photo as see-through', async () => {
    server(() => json({ item: { id: 'a' } }))
    await updateItem('a', { backgroundRemoved: true }, 'data:image/png;base64,NEW')
    expect(preparePhoto).toHaveBeenCalledWith('data:image/png;base64,NEW', { transparent: true })
  })

  it('gives null for a piece that is gone, and takes it out of the copy', async () => {
    store.set('closet:u1', [shirt, { id: 'b' }])
    const before = writeCount()
    server(() => json({ error: 'Not found.' }, 404))
    expect(await updateItem('a', { name: 'Blouse' })).toBeNull()
    expect(store.get('closet:u1')).toEqual([{ id: 'b' }])
    expect(writeCount()).toBe(before + 1)
  })

  it("throws on other failures, or offline, and doesn't touch the copy", async () => {
    store.set('closet:u1', [shirt])
    const before = writeCount()
    server(failing)
    await expect(updateItem('a', { name: 'Blouse' })).rejects.toMatchObject({ message: 'Something broke.', status: 500 })
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Load failed')
    })
    await expect(updateItem('a', { name: 'Blouse' })).rejects.toMatchObject({ offline: true, message: "You're offline. Connect to make changes." })
    expect(store.get('closet:u1')).toEqual([shirt])
    expect(writeCount()).toBe(before)
  })
})

describe('subcategories', () => {
  const work = { id: 'subcat-work', category: 'top', name: 'Work' }
  const black = { id: 'subcat-black', category: 'top', name: 'Black' }

  it('addSubcategory gives it an id, saves it to the account, then the copy', async () => {
    const before = writeCount()
    const fetchMock = server((path, init) => json({ subcategory: JSON.parse(init.body) }, 201))

    const saved = await addSubcategory({ category: 'top', name: 'Work' })

    expect(saved.id).toMatch(/^subcat-./)
    expect(saved).toMatchObject({ category: 'top', name: 'Work' })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/subcategories')
    expect(fetchMock.mock.calls[0][1].method).toBe('POST')
    expect(events).toEqual(['server', 'copy'])
    expect(store.get('subcategories:u1')).toEqual([saved])
    expect(writeCount()).toBe(before + 1)
  })

  it('addSubcategory keeps the id it is given, and a create sent again stays one in the copy', async () => {
    const fetchMock = server((path, init) => json({ subcategory: JSON.parse(init.body) }, 200))
    await addSubcategory(work)
    await addSubcategory(work)
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).id)).toEqual(['subcat-work', 'subcat-work'])
    expect(store.get('subcategories:u1')).toEqual([work])
  })

  it("renameSubcategory sends the name and puts the server's subcategory in the copy", async () => {
    store.set('subcategories:u1', [work, black])
    const fetchMock = server(() => json({ subcategory: { ...work, name: 'Office' } }))

    expect(await renameSubcategory('subcat-work', 'Office')).toEqual({ ...work, name: 'Office' })

    const [path, init] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/subcategories/subcat-work')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ name: 'Office' })
    expect(store.get('subcategories:u1')).toEqual([{ ...work, name: 'Office' }, black])
  })

  it('removeSubcategory deletes it from the account, then from the copy and from every piece in the copy', async () => {
    store.set('subcategories:u1', [work, black])
    const blazer = { id: 'a', category: 'top', subcategories: ['subcat-work', 'subcat-black'] }
    const tee = { id: 'b', category: 'top', subcategories: ['subcat-black'] }
    const old = { id: 'c', category: 'top' }
    store.set('closet:u1', [blazer, tee, old])
    const before = writeCount()
    const fetchMock = server(() => json({ ok: true }))

    expect(await removeSubcategory('subcat-work')).toBe(true)

    expect(fetchMock.mock.calls[0][0]).toBe('/api/subcategories/subcat-work')
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE')
    expect(events[0]).toBe('server')
    expect(store.get('subcategories:u1')).toEqual([black])
    expect(store.get('closet:u1')).toEqual([{ ...blazer, subcategories: ['subcat-black'] }, tee, old])
    expect(writeCount()).toBeGreaterThan(before)
  })

  it('a rename or delete of one deleted on another device gives null or false, and takes it out of the copy and its pieces', async () => {
    const blazer = { id: 'a', category: 'top', subcategories: ['subcat-work', 'subcat-black'] }
    store.set('subcategories:u1', [work, black])
    store.set('closet:u1', [blazer])
    const before = writeCount()
    server(() => json({ error: 'Not found.' }, 404))

    expect(await renameSubcategory('subcat-work', 'Office')).toBeNull()
    expect(store.get('subcategories:u1')).toEqual([black])
    expect(store.get('closet:u1')).toEqual([{ ...blazer, subcategories: ['subcat-black'] }])
    expect(writeCount()).toBeGreaterThan(before)

    expect(await removeSubcategory('subcat-black')).toBe(false)
    expect(store.get('subcategories:u1')).toEqual([])
    expect(store.get('closet:u1')).toEqual([{ ...blazer, subcategories: [] }])
  })

  it("each one leaves the copy alone when the server fails or can't be reached", async () => {
    store.set('subcategories:u1', [work])
    store.set('closet:u1', [{ id: 'a', category: 'top', subcategories: ['subcat-work'] }])
    const before = writeCount()
    server(() => json({ error: 'You already have a subcategory with that name.' }, 409))
    await expect(addSubcategory({ category: 'top', name: 'work' })).rejects.toMatchObject({ status: 409 })
    await expect(renameSubcategory('subcat-work', 'Black')).rejects.toMatchObject({ status: 409 })
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Load failed')
    })
    await expect(removeSubcategory('subcat-work')).rejects.toMatchObject({ offline: true })
    expect(store.get('subcategories:u1')).toEqual([work])
    expect(store.get('closet:u1')).toEqual([{ id: 'a', category: 'top', subcategories: ['subcat-work'] }])
    expect(writeCount()).toBe(before)
  })
})

describe('removeItem', () => {
  it('deletes from the account, then from the copy', async () => {
    store.set('closet:u1', [{ id: 'a' }, { id: 'b' }])
    const fetchMock = server(() => json({ ok: true }))
    await removeItem('a')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/items/a')
    expect(events).toEqual(['server', 'copy'])
    expect(store.get('closet:u1')).toEqual([{ id: 'b' }])
  })

  it('keeps the copy when the server fails', async () => {
    store.set('closet:u1', [{ id: 'a' }])
    server(failing)
    await expect(removeItem('a')).rejects.toThrow()
    expect(store.get('closet:u1')).toEqual([{ id: 'a' }])
  })
})

describe('looks', () => {
  it('saveLook gives the look an id and savedAt, saves it to the account, then the copy', async () => {
    const fetchMock = server((path, init) => json({ look: JSON.parse(init.body) }, 201))
    const look = await saveLook({ itemIds: { type: 'dress', dress: 'a' }, aesthetic: 'cozy', weather: 'rain' })
    expect(look.id).toMatch(/^look-./)
    expect(Date.parse(look.savedAt)).not.toBeNaN()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/looks')
    expect(events).toEqual(['server', 'copy'])
    expect(store.get('looks:u1')).toEqual([look])
  })

  it('saveLook and addPlan use the id they are given', async () => {
    const fetchMock = server((path, init) => json({ look: JSON.parse(init.body), plan: JSON.parse(init.body) }, 201))
    expect((await saveLook({ id: 'look-keep', aesthetic: 'cozy' })).id).toBe('look-keep')
    expect((await addPlan({ id: 'plan-keep', date: '2026-01-01' })).id).toBe('plan-keep')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('pendingId keeps one id until the thing changes or the save worked', () => {
    const pending = {}
    const first = pendingId(pending, { name: 'Shirt' }, 'item')
    expect(first).toMatch(/^item-./)
    expect(pendingId(pending, { name: 'Shirt' }, 'item')).toBe(first)
    const changed = pendingId(pending, { name: 'Skirt' }, 'item')
    expect(changed).not.toBe(first)
    pending.id = null
    expect(pendingId(pending, { name: 'Skirt' }, 'item')).not.toBe(changed)
  })

  it('saveLook keeps the copy when the server fails', async () => {
    server(failing)
    await expect(saveLook({ aesthetic: 'cozy' })).rejects.toThrow()
    expect(store.has('looks:u1')).toBe(false)
  })

  it('removeLook deletes from the account, then the copy', async () => {
    store.set('looks:u1', [{ id: 'l1' }, { id: 'l2' }])
    const fetchMock = server(() => json({ ok: true }))
    await removeLook('l1')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/looks/l1')
    expect(store.get('looks:u1')).toEqual([{ id: 'l2' }])
  })
})

describe('plans', () => {
  it('addPlan gives the plan an id and createdAt, saves it to the account, then the copy', async () => {
    const fetchMock = server((path, init) => json({ plan: JSON.parse(init.body) }, 201))
    const plan = await addPlan({ date: '2026-12-21', occasion: 'Work', notes: '', outfit: { type: 'dress', dress: 'a' } })
    expect(plan.id).toMatch(/^plan-./)
    expect(Date.parse(plan.createdAt)).not.toBeNaN()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/plans')
    expect(events).toEqual(['server', 'copy'])
    expect(store.get('plans:u1')).toEqual([plan])
  })

  it("updatePlan sends only the changes, and puts the server's plan in the copy", async () => {
    store.set('plans:u1', [{ id: 'p1', date: '2026-12-21' }, { id: 'p2', date: '2026-12-22' }])
    const updated = { id: 'p1', date: '2026-12-23', updatedAt: '2026-12-20T10:00:00.000Z' }
    const fetchMock = server(() => json({ plan: updated }))
    expect(await updatePlan('p1', { date: '2026-12-23' })).toEqual(updated)
    const [path, init] = fetchMock.mock.calls[0]
    expect(path).toBe('/api/plans/p1')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ date: '2026-12-23' })
    expect(store.get('plans:u1')).toEqual([updated, { id: 'p2', date: '2026-12-22' }])
  })

  it('updatePlan gives null for a plan that is gone, and throws on other failures', async () => {
    store.set('plans:u1', [{ id: 'p1' }])
    server(() => json({ error: 'Not found.' }, 404))
    expect(await updatePlan('p1', { notes: 'x' })).toBeNull()
    server(failing)
    await expect(updatePlan('p1', { notes: 'x' })).rejects.toThrow()
    expect(store.get('plans:u1')).toEqual([{ id: 'p1' }])
  })

  it('removePlan deletes from the account, then the copy, and keeps the copy on failure', async () => {
    store.set('plans:u1', [{ id: 'p1' }, { id: 'p2' }])
    server(failing)
    await expect(removePlan('p1')).rejects.toThrow()
    expect(store.get('plans:u1')).toHaveLength(2)
    const fetchMock = server(() => json({ ok: true }))
    await removePlan('p1')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/plans/p1')
    expect(store.get('plans:u1')).toEqual([{ id: 'p2' }])
  })
})
