import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addPlan } from './closetStore'
import { forgetMoveOwner } from './moveLocalCloset'
import { openCloset } from './openCloset'
import { fakeServer } from './test-server'

// A stand-in for the phone's storage: idb-keyval backed by a Map.
const store = vi.hoisted(() => new Map())
vi.mock('idb-keyval', () => ({
  get: async (key) => store.get(key),
  getMany: async (keys) => keys.map((key) => store.get(key)),
  set: async (key, value) => {
    store.set(key, value)
  },
  setMany: async (entries) => {
    for (const [key, value] of entries) store.set(key, value)
  },
  update: async (key, change) => {
    store.set(key, change(store.get(key)))
  },
  del: async (key) => {
    store.delete(key)
  },
  delMany: async (keys) => {
    for (const key of keys) store.delete(key)
  },
}))

// Cropping and preparing need a browser.
vi.mock('./cropToClothing', async (importOriginal) => ({
  ...(await importOriginal()),
  cropToClothing: vi.fn(async (dataUrl) => dataUrl),
}))
vi.mock('./photoUpload', async (importOriginal) => {
  const { fakePreparePhoto } = await import('./test-server')
  return { ...(await importOriginal()), preparePhoto: vi.fn(fakePreparePhoto) }
})

const shirt = { id: 'item-1', name: 'Shirt', category: 'top', image: 'data:image/png;base64,SHIRT', backgroundRemoved: true, cropped: true }
const jeans = { id: 'item-2', name: 'Jeans', category: 'bottom', image: 'data:image/jpeg;base64,JEANS', backgroundRemoved: false }
const look = { id: 'look-1', itemIds: { type: 'separates', top: 'item-1', bottom: 'item-2' }, aesthetic: 'cozy', weather: 'rain' }
const plan = { id: 'plan-1', date: '2026-12-21', occasion: 'Work', notes: '', outfit: look.itemIds }

function oldCloset() {
  store.set('closet', [shirt, jeans])
  store.set('looks', [look])
  store.set('plans', [plan])
}

// Records what openCloset tells the app.
function screen({ cancelled = () => false } = {}) {
  const calls = []
  const ui = {
    closet: (closet) => calls.push(['closet', closet]),
    moving: (progress) => calls.push(['moving', progress]),
    moveFailed: (failed) => calls.push(['moveFailed', failed]),
    error: (message) => calls.push(['error', message]),
    isCancelled: cancelled,
  }
  const all = (name) => calls.filter(([call]) => call === name).map(([, value]) => value)
  return { ui, calls, all, last: (name) => all(name).at(-1) }
}

const ids = (list) => list.map((record) => record.id)
const signedIn = (id) => ({ status: 'signed-in', user: { id, name: id } })
const photoRequests = () => server.requests.filter(([method, path]) => method === 'GET' && path.endsWith('/photo'))
let server

beforeEach(() => {
  store.clear()
  server = fakeServer()
  vi.stubGlobal('fetch', server.fetch)
})

afterEach(() => vi.unstubAllGlobals())

describe('openCloset, signed in', () => {
  it('moves the old closet behind the moving card, then shows it from the account without downloading photos again', async () => {
    oldCloset()
    const { ui, calls, all, last } = screen()

    await openCloset(signedIn('u1'), ui)

    // No "0 of 0": the card shows no count until the total is known, and goes away when the move ends.
    expect(all('moving')).toEqual([{ done: 0, total: null }, { done: 0, total: 4 }, { done: 1, total: 4 }, { done: 2, total: 4 }, { done: 3, total: 4 }, { done: 4, total: 4 }, null])
    expect(calls.findIndex(([call, value]) => call === 'moving' && value === null)).toBeLessThan(calls.length - 1)
    expect(all('moveFailed')).toEqual([false])
    expect(all('error')).toEqual([])
    const shown = last('closet')
    expect(ids(shown.items)).toEqual(['item-1', 'item-2'])
    expect(shown.items.every((item) => item.image.startsWith('data:image/png;base64,'))).toBe(true)
    expect(ids(shown.looks)).toEqual(['look-1'])
    expect(ids(shown.plans)).toEqual(['plan-1'])
    expect(photoRequests()).toEqual([])
    expect(['closet', 'looks', 'plans', 'moveProgress', 'moveOwner'].some((key) => store.has(key))).toBe(false)
  })

  it('keeps what the account refuses for good under unmoved, moves the rest, and shows no notice', async () => {
    const hat = { ...jeans, id: 'item-3', category: 'hat' }
    store.set('closet', [shirt, hat, jeans])
    const { ui, all, last } = screen()

    await openCloset(signedIn('u1'), ui)

    expect(store.get('unmoved')).toEqual({ items: [hat], looks: [], plans: [] })
    expect(ids(last('closet').items)).toEqual(['item-1', 'item-2'])
    expect(all('moveFailed')).toEqual([false])
    expect(store.has('closet')).toBe(false)
  })

  it("doesn't block on a temporary failure: the pages show what moved, with a notice, and Try again carries on", async () => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/looks' ? 503 : null)
    const first = screen()

    await openCloset(signedIn('u1'), first.ui)

    expect(first.all('moveFailed')).toEqual([false, true])
    expect(first.last('moving')).toBeNull()
    expect(first.all('error')).toEqual([])
    // The copy with what moved, then the account after the sync.
    expect(first.all('closet').slice(1).map((closet) => ids(closet.items))).toEqual([['item-1', 'item-2'], ['item-1', 'item-2']])
    expect(server.requests.at(-1)).toEqual(['GET', '/api/closet', 200])
    expect(store.has('looks') && store.has('plans')).toBe(true)

    server.fail = () => null
    server.requests.length = 0
    const again = screen()
    await openCloset(signedIn('u1'), again.ui)
    expect(again.all('moveFailed')).toEqual([false])
    expect(server.requests.filter(([method]) => method === 'POST').map(([, path]) => path)).toEqual(['/api/looks', '/api/plans'])
    expect(ids(again.last('closet').looks)).toEqual(['look-1'])
  })

  it("leaves a move to the account it started for: another account signing in on the phone doesn't get the old data", async () => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/looks' ? 503 : null)
    await openCloset(signedIn('u1'), screen().ui)
    await openCloset({ status: 'signed-out' }, screen().ui)
    server.fail = () => null

    server.user = 'u2'
    const other = screen()
    await openCloset(signedIn('u2'), other.ui)
    expect(other.all('moving')).toEqual([])
    expect(other.last('closet')).toEqual({ items: [], looks: [], plans: [], subcategories: [] })
    expect(server.account('u2').looks.size).toBe(0)
    expect(store.has('looks')).toBe(true)
    await openCloset({ status: 'signed-out' }, screen().ui)

    server.user = 'u1'
    const back = screen()
    await openCloset(signedIn('u1'), back.ui)
    expect(ids(back.last('closet').looks)).toEqual(['look-1'])
    expect(store.has('looks')).toBe(false)
  })

  it('after this phone deletes the account, the next account made here carries the move on', async () => {
    oldCloset()
    server.fail = (method, path) => (path === '/api/looks' ? 503 : null)
    await openCloset(signedIn('u1'), screen().ui)
    // What deleteAccount does, then the app signs out.
    await forgetMoveOwner('u1')
    await openCloset({ status: 'signed-out' }, screen().ui)
    server.fail = () => null

    server.user = 'u2'
    const next = screen()
    await openCloset(signedIn('u2'), next.ui)

    expect(ids(next.last('closet').looks)).toEqual(['look-1'])
    expect(ids(next.last('closet').plans)).toEqual(['plan-1'])
    expect(['closet', 'looks', 'plans', 'moveProgress', 'moveOwner'].some((key) => store.has(key))).toBe(false)
  })

  it('reads the account again when a change lands during the sync, so the change stays on screen', async () => {
    store.set('lastUser', 'u1')
    store.set('closet:u1', [])
    store.set('looks:u1', [])
    store.set('plans:u1', [])
    let first = true
    server.afterCloset = async () => {
      if (!first) return
      first = false
      await addPlan({ date: '2026-12-22', occasion: 'Dinner', notes: '', outfit: null })
    }
    const { ui, last } = screen()

    await openCloset(signedIn('u1'), ui)

    expect(last('closet').plans.map((each) => each.occasion)).toEqual(['Dinner'])
    expect(store.get('plans:u1').map((each) => each.occasion)).toEqual(['Dinner'])
  })

  it("shows the copy's subcategories at once, then the account's", async () => {
    const work = { id: 'subcat-work', category: 'top', name: 'Work' }
    store.set('lastUser', 'u1')
    store.set('closet:u1', [])
    store.set('subcategories:u1', [work])
    server.account().subcategories.set('subcat-party', { id: 'subcat-party', category: 'dress', name: 'Going out' })
    server.account().subcategories.set(work.id, work)
    const { ui, all } = screen()

    await openCloset(signedIn('u1'), ui)

    expect(all('closet').map((closet) => ids(closet.subcategories))).toEqual([['subcat-work'], ['subcat-party', 'subcat-work']])
  })

  it('without a copy, the pages wait for the server, and say so when it fails', async () => {
    server.fail = () => 503
    const { ui, all } = screen()
    await openCloset(signedIn('u1'), ui)
    expect(all('closet')).toEqual([null])
    expect(all('error')).toEqual(['Could not load your saved clothes.'])
  })

  it('with a copy, shows it at once and keeps it when the refresh fails', async () => {
    store.set('closet:u1', [{ ...shirt, image: 'data:image/png;base64,KEPT' }])
    server.fail = () => 'offline'
    const { ui, all } = screen()
    await openCloset(signedIn('u1'), ui)
    expect(all('closet').map((closet) => ids(closet.items))).toEqual([['item-1']])
    expect(all('error')).toEqual([])
  })

  it('shows nothing more once cancelled, and syncs nothing after a cancelled move', async () => {
    oldCloset()
    let cancelled = false
    const { ui, calls } = screen({ cancelled: () => cancelled })
    server.fail = (method, path) => {
      if (path === '/api/plans') cancelled = true
      return null
    }
    await openCloset(signedIn('u1'), ui)
    expect(calls.at(-1)).toEqual(['moving', { done: 3, total: 4 }])
    expect(server.requests.some(([, path]) => path === '/api/closet')).toBe(false)
  })
})

describe('openCloset, offline', () => {
  it("opens the last account's copy, without asking the server", async () => {
    store.set('lastUser', 'u1')
    store.set('closet:u1', [{ ...shirt, image: 'data:image/png;base64,KEPT' }])
    const { ui, all } = screen()
    await openCloset({ status: 'offline' }, ui)
    expect(all('closet')).toEqual([{ items: [{ ...shirt, image: 'data:image/png;base64,KEPT' }], looks: [], plans: [], subcategories: [] }])
    expect(server.requests).toEqual([])
  })

  it("shows the copy's subcategories", async () => {
    const work = { id: 'subcat-work', category: 'top', name: 'Work' }
    store.set('lastUser', 'u1')
    store.set('closet:u1', [{ ...shirt, subcategories: ['subcat-work'] }])
    store.set('subcategories:u1', [work])
    const { ui, last } = screen()
    await openCloset({ status: 'offline' }, ui)
    expect(last('closet').subcategories).toEqual([work])
  })

  it('with no copy, shows the closet from before to look at, or nothing', async () => {
    const empty = screen()
    await openCloset({ status: 'offline' }, empty.ui)
    expect(empty.all('closet')).toEqual([{ items: [], looks: [], plans: [], subcategories: [] }])

    oldCloset()
    const { ui, all } = screen()
    await openCloset({ status: 'offline' }, ui)
    expect(all('closet')).toEqual([{ items: [shirt, jeans], looks: [look], plans: [plan], subcategories: [] }])
    expect(store.get('closet')).toEqual([shirt, jeans])
  })
})

describe('openCloset, signed out', () => {
  it("clears the last account's copy and the screen, and keeps the phone's own old data", async () => {
    store.set('lastUser', 'u1')
    store.set('closet:u1', [shirt])
    store.set('closet', [jeans])
    store.set('unmoved', { items: [], looks: [], plans: [] })
    const { ui, calls } = screen()

    await openCloset({ status: 'signed-out' }, ui)

    expect(calls).toEqual([['closet', null], ['moving', null], ['moveFailed', false]])
    expect([...store.keys()].sort()).toEqual(['closet', 'unmoved'])
  })
})
