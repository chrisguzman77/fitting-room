import { del, delMany, get, getMany, set, update } from 'idb-keyval'
import { createItem, createLook, createPlan } from './api/closet'
import { currentOwner, putInCopy } from './closetStore'
import { cropToClothing, needsCrop } from './cropToClothing'
import { normalizeOutfit } from './outfit'
import { blobToDataUrl, photoAsIs, preparePhoto } from './photoUpload'

// Where the phone kept everything before the closet followed the account. The phone copy uses the same
// names with the account's id after them.
const OLD_KEYS = ['closet', 'looks', 'plans']
// How many records of each old list are done, { closet, looks, plans }. Counting them is far cheaper
// than rewriting an old list, with all its photos, after every record.
const PROGRESS = 'moveProgress'
// The account the move started for: only it carries the move on.
const MOVE_OWNER = 'moveOwner'
// What the account refused for good, { items, looks, plans }: kept on the phone, never shown or deleted.
const UNMOVED = 'unmoved'
const UNMOVED_LISTS = { closet: 'items', looks: 'looks', plans: 'plans' }
// The server takes 60 changes a minute, so a big closet pauses now and then.
const RETRY_AFTER_MS = 10_000
// Answers that sending again won't change: bad data (400), a full closet (403), a photo too large (413).
const REFUSED = [400, 403, 413]
// Moved records wait in memory and go into the phone copy this many at a time: each write rewrites the
// copy's whole list, photos included.
const COPY_BATCH = 10

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// True while the phone still has its closet from before, unless a move into another account started.
export async function hasLocalCloset(userId) {
  const [owner, ...lists] = await getMany([MOVE_OWNER, ...OLD_KEYS])
  return (owner === undefined || owner === userId) && lists.some((list) => list !== undefined)
}

// What is left of the closet from before, as { items, looks, plans }, or null when there is none.
export async function readLocalCloset() {
  const [handled = {}, ...lists] = await getMany([PROGRESS, ...OLD_KEYS])
  if (lists.every((list) => list === undefined)) return null
  const [items, looks, plans] = OLD_KEYS.map((key, index) => (lists[index] || []).slice(handled[key] || 0))
  return { items, looks, plans }
}

// After this phone deletes an account, what is left of the old closet can move into the next account
// made here. Another account's move stays theirs.
export async function forgetMoveOwner(userId) {
  if ((await get(MOVE_OWNER)) === userId) await del(MOVE_OWNER)
}

// The server takes only string ids, in outfits too.
const textId = (id) => (id === null || id === undefined ? id : String(id))

function outfitWithTextIds(outfit) {
  const normalized = normalizeOutfit(outfit)
  for (const slot of ['top', 'bottom', 'dress', 'shoes']) normalized[slot] = textId(normalized[slot])
  normalized.accessories = normalized.accessories.map(String)
  return normalized
}

// stillTheirs() throws once the account the move is for isn't the open one, so a retry after the wait
// can't land in whoever signed in meanwhile.
async function patiently(request, wait, stillTheirs) {
  for (;;) {
    try {
      return await request()
    } catch (error) {
      if (error.status !== 429) throw error
      await wait(RETRY_AFTER_MS)
      stillTheirs()
    }
  }
}

// Each mover sends one record and returns it as the phone copy keeps it.
// Photos saved before cropping existed are cropped on the way; one that can't be cropped goes as it is.
async function moveItem(item, wait, stillTheirs) {
  let { image, cropped } = item
  if (needsCrop(item)) {
    try {
      image = await cropToClothing(image)
      cropped = true
    } catch {
      // Keep the photo as it is.
    }
  }
  let photo
  try {
    photo = await preparePhoto(image, { transparent: item.backgroundRemoved !== false })
  } catch (error) {
    // The canvas can fail on an iPhone low on memory. A photo the server takes as it is still goes;
    // only a missing or unreadable one is refused.
    photo = await photoAsIs(image)
    if (!photo) throw error
  }
  const saved = await patiently(() => createItem({ ...item, id: textId(item.id), cropped }, photo), wait, stillTheirs)
  // The account has it now. A photo that can't be kept on the phone stays '', and the next sync downloads it.
  return { ...saved, image: await blobToDataUrl(photo).catch(() => '') }
}

function moveLook(look, wait, stillTheirs) {
  const data = { ...look, id: textId(look.id), itemIds: outfitWithTextIds(look.itemIds) }
  return patiently(() => createLook(data), wait, stillTheirs)
}

function movePlan(plan, wait, stillTheirs) {
  const data = { ...plan, id: textId(plan.id), outfit: outfitWithTextIds(plan.outfit), lookId: textId(plan.lookId) }
  return patiently(() => createPlan(data), wait, stillTheirs)
}

const MOVERS = { closet: moveItem, looks: moveLook, plans: movePlan }

// A refusal, or a failure of the record itself (a photo that is missing or can't be read), won't go
// better next time. No connection, any other server answer (trouble, a 401) or a stop might.
function refusedForGood(error) {
  return error.status ? REFUSED.includes(error.status) : !error.offline && !error.stopped
}

function keepUnmoved(key, record) {
  const list = UNMOVED_LISTS[key]
  return update(UNMOVED, (unmoved = { items: [], looks: [], plans: [] }) => ({ ...unmoved, [list]: [...unmoved[list], record] }))
}

let running = null
let progress = [0, null]
let report = () => {}

function tell(done, total) {
  progress = [done, total]
  report(done, total)
}

async function move(userId, wait) {
  const [owner, handled = {}, ...lists] = await getMany([MOVE_OWNER, PROGRESS, ...OLD_KEYS])
  if (owner === undefined) await set(MOVE_OWNER, userId)
  const total = lists.reduce((sum, list) => sum + (list || []).length, 0)
  let done = OLD_KEYS.reduce((sum, key) => sum + (handled[key] || 0), 0)
  tell(done, total)

  // Signing out or into another account stops the move; it carries on when this account opens again.
  function stillTheirs() {
    if (currentOwner() !== userId) {
      throw Object.assign(new Error('Another account is open, so the move stopped.'), { stopped: true })
    }
  }

  // Moved but not yet in the copy. If the app closes first, the next sync downloads those photos.
  const unwritten = { closet: [], looks: [], plans: [] }
  let waiting = 0
  async function writeToCopy() {
    for (const key of OLD_KEYS) {
      if (unwritten[key].length > 0) await putInCopy(userId, key, unwritten[key])
      unwritten[key] = []
    }
    waiting = 0
  }

  try {
    for (const [index, key] of OLD_KEYS.entries()) {
      const list = lists[index] || []
      for (let position = handled[key] || 0; position < list.length; position += 1) {
        stillTheirs()
        try {
          unwritten[key].push(await MOVERS[key](list[position], wait, stillTheirs))
          waiting += 1
        } catch (error) {
          if (!refusedForGood(error)) throw error
          await keepUnmoved(key, list[position])
        }
        if (waiting >= COPY_BATCH) await writeToCopy()
        handled[key] = position + 1
        await set(PROGRESS, handled)
        done += 1
        tell(done, total)
      }
    }
  } finally {
    await writeToCopy()
  }
  await delMany([...OLD_KEYS, PROGRESS, MOVE_OWNER])
}

// Moves the phone's old closet, looks and plans into the account, one record at a time, each with its
// own id (the server answers 200 for one it already has). A moved record goes into the phone copy, items
// with their uploaded photo; one the account refuses for good is kept under `unmoved`. No connection or
// server trouble stops the move, and the next call carries on from there. When every record is done the
// old keys are deleted. onProgress(done, total) follows along; wait is replaceable so tests don't sleep.
// One move runs at a time: a second call joins the running one and follows its progress instead.
export function moveLocalCloset(userId, { onProgress = () => {}, wait = sleep } = {}) {
  report = onProgress
  if (running) {
    onProgress(...progress)
  } else {
    running = move(userId, wait).finally(() => {
      running = null
    })
  }
  return running
}
