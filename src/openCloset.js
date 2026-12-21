import { clearCopy, getLastUser, readCopy, setOwner } from './closetStore'
import { hasLocalCloset, moveLocalCloset, readLocalCloset } from './moveLocalCloset'
import { syncCloset } from './syncCloset'

const noCloset = { items: [], looks: [], plans: [], subcategories: [] }
const LOAD_FAILED = 'Could not load your saved clothes.'

// Opens the closet for the account's status ('signed-in', 'offline' or 'signed-out') and tells the app
// what to show through `ui`:
//   ui.closet(closet)      the { items, looks, plans, subcategories } to show, or null while the pages wait
//                          for the server
//   ui.moving(progress)    { done, total } while the old closet moves (total null until known), else null
//   ui.moveFailed(failed)  whether to show "Couldn't finish moving your closet." with Try again
//   ui.error(message)      there is nothing to show
//   ui.isCancelled()       true once the app has moved on: nothing more is shown, and no new work starts
export async function openCloset(account, ui) {
  const live = (show) => (value) => {
    if (!ui.isCancelled()) show(value)
  }
  const closet = live(ui.closet)
  const moving = live(ui.moving)
  const moveFailed = live(ui.moveFailed)
  const error = live(ui.error)

  if (account.status === 'signed-out') {
    try {
      // Signing out, deleting the account or a session that ended leaves nothing of it on the phone.
      await clearCopy(await getLastUser())
    } finally {
      closet(null)
      moving(null)
      moveFailed(false)
    }
    return
  }

  try {
    if (account.status === 'offline') {
      const userId = await getLastUser()
      if (userId) await setOwner(userId)
      // No account opened on this phone yet: its closet from before, to look at. That one has no
      // subcategories.
      closet({ subcategories: [], ...((await readCopy()) || (await readLocalCloset()) || noCloset) })
      return
    }

    const userId = account.user.id
    await setOwner(userId)
    let copy = await readCopy()
    closet(copy)
    moveFailed(false)

    if ((await hasLocalCloset(userId)) && !ui.isCancelled()) {
      moving({ done: 0, total: null })
      try {
        await moveLocalCloset(userId, { onProgress: (done, total) => moving({ done, total }) })
      } catch {
        // What moved is in the copy; the rest waits for Try again or the next open.
        moveFailed(true)
      }
      moving(null)
      if (ui.isCancelled()) return
      copy = await readCopy()
      closet(copy)
    }
    if (ui.isCancelled()) return

    try {
      closet(await syncCloset(userId))
    } catch {
      // With the copy on screen, a failed refresh keeps showing it; the next open tries again.
      if (!copy) error(LOAD_FAILED)
    }
  } catch {
    error(LOAD_FAILED)
  }
}
