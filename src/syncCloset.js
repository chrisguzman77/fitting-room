import { fetchCloset, fetchPhoto } from './api/closet'
import { currentOwner, readCopy, writeCopy, writeCount } from './closetStore'

// A few photos at once is quicker than one by one, without flooding a weak connection.
const DOWNLOADS_AT_ONCE = 4
// Reads of the account before giving up while changes keep landing; the next open tries again.
const MAX_READS = 3

// What decides whether the copy needs writing: its data, and which pieces have a photo (a changed photo
// comes with a new photoVersion, which is part of the data). Comparing this instead of the photos keeps
// a launch from rewriting every photo.
function fingerprint({ items, looks, plans, subcategories }) {
  return JSON.stringify([items.map((item) => ({ ...item, image: Boolean(item.image) })), looks, plans, subcategories])
}

// Which photo of a piece: an edit that replaces the photo gives the piece a new photoVersion. The copy
// notes the photoVersion of the photo it actually holds in `imageVersion` (copy only), as an edit on this
// phone can bring a newer photoVersion than its photo. A copy written before imageVersion existed doesn't
// say, so a piece whose photo was ever changed downloads once. Pieces never photo-edited have neither,
// and keep their photo.
const heldPhoto = (item) => `${item.id} ${item.imageVersion ?? ''}`
const currentPhoto = (item) => `${item.id} ${item.photoVersion ?? ''}`

async function sync(userId) {
  // Kept across reads, so reading the account again doesn't download them again.
  const downloaded = new Map()

  for (let read = 1; read <= MAX_READS; read += 1) {
    const writesBefore = writeCount()
    const fresh = await fetchCloset()
    const copy = await readCopy()
    // A photo the phone has is reused only while it is still the piece's photo.
    const photos = new Map((copy?.items || []).map((item) => [heldPhoto(item), item.image]))
    const items = fresh.items.map((item) => ({
      ...item,
      imageVersion: item.photoVersion,
      image: photos.get(currentPhoto(item)) || downloaded.get(currentPhoto(item)) || '',
    }))

    const missing = items.filter((item) => !item.image)
    async function downloadMissing() {
      for (let item = missing.shift(); item; item = missing.shift()) {
        // After signing out or into another account, these photos aren't for this phone any more.
        if (currentOwner() !== userId) {
          throw Object.assign(new Error('Another account is open, so the sync stopped.'), { stopped: true })
        }
        try {
          item.image = await fetchPhoto(item.id)
          downloaded.set(currentPhoto(item), item.image)
        } catch {
          // Stays '' until the next sync.
        }
      }
    }
    await Promise.all(Array.from({ length: DOWNLOADS_AT_ONCE }, downloadMissing))

    const closet = { items, looks: fresh.looks, plans: fresh.plans, subcategories: fresh.subcategories }
    // A change made meanwhile may be missing from what was read, so read again.
    if (writeCount() !== writesBefore) continue
    if (!copy || fingerprint(copy) !== fingerprint(closet)) await writeCopy(userId, closet)
    if (writeCount() === writesBefore) return closet
  }
  throw new Error('The closet kept changing while it was read.')
}

const running = new Map()

// Brings the phone copy up to date with the account and returns { items, looks, plans, subcategories }.
// Photos the phone already has are kept, unless the piece's photo was changed since. A photo that fails
// to download stays '' and is tried again next sync.
// One sync runs per account at a time: a second call shares the running one.
export function syncCloset(userId) {
  if (!running.has(userId)) {
    running.set(userId, sync(userId).finally(() => running.delete(userId)))
  }
  return running.get(userId)
}
