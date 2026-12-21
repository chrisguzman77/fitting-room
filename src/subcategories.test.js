import { describe, expect, it } from 'vitest'
import {
  PIECE_SUBCATEGORY_LIMIT,
  SUBCATEGORY_LIMIT,
  SUBCATEGORY_NAME_MAX,
  itemSubcategories,
  nameTaken,
  pieceFull,
  subcategoriesOf,
} from './subcategories'

const work = { id: 'subcat-work', category: 'top', name: 'Work' }
const black = { id: 'subcat-black', category: 'top', name: 'Black' }
const party = { id: 'subcat-party', category: 'dress', name: 'Going out' }
const comfy = { id: 'subcat-comfy', category: 'top', name: 'Comfy  days' }
const list = [work, party, black, comfy]

describe('subcategory rules', () => {
  it('match the server limits', () => {
    expect(SUBCATEGORY_LIMIT).toBe(20)
    expect(SUBCATEGORY_NAME_MAX).toBe(30)
    expect(PIECE_SUBCATEGORY_LIMIT).toBe(10)
  })

  it("subcategoriesOf gives one category's subcategories in the order they were made", () => {
    expect(subcategoriesOf(list, 'top')).toEqual([work, black, comfy])
    expect(subcategoriesOf(list, 'dress')).toEqual([party])
    expect(subcategoriesOf(list, 'shoes')).toEqual([])
  })

  it("itemSubcategories gives the piece's subcategories in list order, ignoring stale and other-category ids", () => {
    const top = { id: 'item-1', category: 'top', subcategories: ['subcat-black', 'subcat-gone', 'subcat-party', 'subcat-work'] }
    expect(itemSubcategories(top, list)).toEqual([work, black])
  })

  it('itemSubcategories gives none for an old piece without the list', () => {
    expect(itemSubcategories({ id: 'item-1', category: 'top' }, list)).toEqual([])
  })

  it("pieceFull is true once 10 of the category's subcategories are on, counting only ones that still exist", () => {
    const tops = Array.from({ length: 12 }, (_, n) => ({ id: `subcat-${n}`, category: 'top', name: `Top ${n}` }))
    const ids = (count) => tops.slice(0, count).map((each) => each.id)
    expect(pieceFull({ category: 'top', subcategories: ids(9) }, tops)).toBe(false)
    expect(pieceFull({ category: 'top', subcategories: ids(10) }, tops)).toBe(true)
    // A deleted one or another category's doesn't count.
    expect(pieceFull({ category: 'top', subcategories: [...ids(9), 'subcat-gone', 'subcat-party'] }, [...tops, party])).toBe(false)
    expect(pieceFull({ category: 'top' }, tops)).toBe(false)
  })

  it('nameTaken compares trimmed, with whitespace runs collapsed, ignoring case, within the category', () => {
    expect(nameTaken(list, 'top', '  work ')).toBe(true)
    expect(nameTaken(list, 'top', 'WORK')).toBe(true)
    expect(nameTaken(list, 'top', 'comfy days')).toBe(true)
    expect(nameTaken(list, 'top', 'Comfy\tDays')).toBe(true)
    expect(nameTaken(list, 'top', 'Going out')).toBe(false)
    expect(nameTaken(list, 'dress', 'going OUT')).toBe(true)
    expect(nameTaken(list, 'top', 'Workwear')).toBe(false)
  })

  it('nameTaken leaves out the subcategory being renamed', () => {
    expect(nameTaken(list, 'top', 'work', 'subcat-work')).toBe(false)
    expect(nameTaken(list, 'top', 'black', 'subcat-work')).toBe(true)
  })

  it('nameTaken handles letters beyond ASCII', () => {
    const summer = { id: 'subcat-ete', category: 'top', name: 'Été' }
    expect(nameTaken([summer], 'top', 'été')).toBe(true)
  })
})
