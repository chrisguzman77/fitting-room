// The person's own subcategories under each fixed category, like "Work" or "Going out" under Tops.
// My Closet, the phone copy and Ask Darling share these rules; the server (worker/closetData.ts) keeps
// the same ones, so a name the app accepts is one the server accepts.

export const SUBCATEGORY_LIMIT = 20
export const SUBCATEGORY_NAME_MAX = 30
// The most one piece can be in; the server keeps only the first this many.
export const PIECE_SUBCATEGORY_LIMIT = 10

// One category's subcategories, in the order they were made.
export function subcategoriesOf(list, category) {
  return list.filter((subcategory) => subcategory.category === category)
}

// The piece's subcategories that still exist and belong to its category, in list order. An id left on
// the piece by a subcategory deleted on another device is skipped.
export function itemSubcategories(item, list) {
  const ids = new Set(item.subcategories || [])
  return list.filter((subcategory) => subcategory.category === item.category && ids.has(subcategory.id))
}

// Whether the piece is in as many subcategories as it can be, so no more can be turned on.
export function pieceFull(item, list) {
  return itemSubcategories(item, list).length >= PIECE_SUBCATEGORY_LIMIT
}

// Names are compared the way the server clips them: trimmed, whitespace runs made one space, any case.
const comparable = (name) => name.replace(/\s+/g, ' ').trim().slice(0, SUBCATEGORY_NAME_MAX).toLowerCase()

// Whether another subcategory of the category already has this name. `exceptId` is the one being renamed.
export function nameTaken(list, category, name, exceptId) {
  const wanted = comparable(name)
  return subcategoriesOf(list, category).some((subcategory) => subcategory.id !== exceptId && comparable(subcategory.name) === wanted)
}
