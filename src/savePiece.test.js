import { describe, expect, it } from 'vitest'
import { savePiece } from './savePiece'

// My Closet's pop-up, as far as a save touches it. As there, × does nothing while a save runs (it is
// disabled), and every Edit is a fresh draft with its own number.
function closet() {
  const state = {
    pieces: [
      { id: 'a', name: 'Blazer' },
      { id: 'b', name: 'Tee' },
    ],
    open: false,
    draft: 0,
    editing: null,
    name: '',
    saving: false,
    error: '',
  }
  return {
    state,
    edit(id) {
      const piece = state.pieces.find((each) => each.id === id)
      Object.assign(state, { open: true, draft: state.draft + 1, editing: id, name: piece.name, error: '' })
    },
    close() {
      if (!state.saving) state.open = false
    },
    save(request) {
      const draft = state.draft
      const id = state.editing
      const name = state.name
      return savePiece(() => request.then(() => ({ id, name })), {
        saving: (running) => {
          state.saving = running
        },
        saved: (piece) => {
          state.pieces = state.pieces.map((each) => (each.id === piece.id ? piece : each))
        },
        close: () => Object.assign(state, { open: false, editing: null, name: '' }),
        failed: (error) => {
          state.error = error.message
        },
        isShowing: () => draft === state.draft,
      })
    },
  }
}

// A server answer that comes when the test says.
function later() {
  let answer
  let fail
  const request = new Promise((resolve, reject) => {
    answer = resolve
    fail = reject
  })
  return { request, answer, fail }
}

describe('savePiece', () => {
  it('puts the piece in the closet, then closes and clears the pop-up it came from', async () => {
    const { state, edit, save } = closet()
    edit('a')
    state.name = 'Navy blazer'
    const server = later()

    const saving = save(server.request)
    expect(state.saving).toBe(true)
    server.answer()
    await saving

    expect(state.pieces[0]).toEqual({ id: 'a', name: 'Navy blazer' })
    expect(state).toMatchObject({ open: false, editing: null, name: '', saving: false })
  })

  it('stays open while saving, and a save that finishes after another Edit opened leaves that pop-up as it is', async () => {
    const { state, edit, close, save } = closet()
    edit('a')
    state.name = 'Navy blazer'
    const server = later()
    const saving = save(server.request)

    close()
    expect(state).toMatchObject({ open: true, editing: 'a' })

    edit('b')
    state.name = 'Striped tee'
    server.answer()
    await saving

    // A's change is in the closet; B's pop-up is still open with what the person typed.
    expect(state.pieces).toEqual([
      { id: 'a', name: 'Navy blazer' },
      { id: 'b', name: 'Tee' },
    ])
    expect(state).toMatchObject({ open: true, editing: 'b', name: 'Striped tee', saving: false, error: '' })
  })

  it("says why a save failed on the draft it came from, but not on a newer one", async () => {
    const { state, edit, save } = closet()
    edit('a')
    const first = later()
    const failing = save(first.request)
    first.fail(new Error('You are offline.'))
    await failing
    expect(state).toMatchObject({ open: true, editing: 'a', error: 'You are offline.', saving: false })

    const second = later()
    const stale = save(second.request)
    edit('b')
    second.fail(new Error('Something broke.'))
    await stale
    expect(state).toMatchObject({ open: true, editing: 'b', error: '', saving: false })
    expect(state.pieces[0]).toEqual({ id: 'a', name: 'Blazer' })
  })
})
