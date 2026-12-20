import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addItem, getCloset, updateItem } from './closetStore'

// A stand-in for the phone's storage: idb-keyval backed by a Map.
const store = vi.hoisted(() => new Map())
vi.mock('idb-keyval', () => ({
  get: async (key) => store.get(key),
  update: async (key, change) => {
    store.set(key, change(store.get(key)))
  },
}))

beforeEach(() => store.clear())

describe('updateItem', () => {
  it('changes only the given fields of that one item, and returns it', async () => {
    const shirt = await addItem({ name: 'Shirt', image: 'data:image/webp;base64,big' })
    const jeans = await addItem({ name: 'Jeans', image: 'data:image/webp;base64,wide' })
    const updated = await updateItem(jeans.id, { image: 'data:image/webp;base64,small', cropped: true })
    expect(updated).toEqual({ ...jeans, image: 'data:image/webp;base64,small', cropped: true })
    expect(await getCloset()).toEqual([shirt, updated])
  })

  it('never changes the id', async () => {
    const shirt = await addItem({ name: 'Shirt' })
    expect((await updateItem(shirt.id, { id: 'other', name: 'Tee' })).id).toBe(shirt.id)
  })

  it('returns null and changes nothing for an item that is gone', async () => {
    const shirt = await addItem({ name: 'Shirt' })
    expect(await updateItem('missing', { cropped: true })).toBeNull()
    expect(await getCloset()).toEqual([shirt])
  })
})
