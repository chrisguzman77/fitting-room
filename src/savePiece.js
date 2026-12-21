// Saves what My Closet's Add or Edit pop-up holds. A save can take seconds (a photo upload on a phone).
// The pop-up can't be closed while it runs, but another piece's Edit can still be reached from the
// keyboard, so the save only answers to the draft it came from:
//   ui.saving(running)  true while the save runs, then false
//   ui.saved(result)    always: the closet shows what was saved
//   ui.close()          only while that draft is still showing: the pop-up closes and is cleared
//   ui.failed(error)    only while that draft is still showing: it says what went wrong
//   ui.isShowing()      whether the draft the save came from is still the one showing
// A pop-up opened meanwhile for another piece is left as the person has it.
export async function savePiece(save, ui) {
  ui.saving(true)
  let result
  try {
    result = await save()
  } catch (error) {
    if (ui.isShowing()) ui.failed(error)
    return
  } finally {
    ui.saving(false)
  }
  ui.saved(result)
  if (ui.isShowing()) ui.close()
}
