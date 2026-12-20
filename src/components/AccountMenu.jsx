import { useState } from 'react'
import { deleteAccount, signOut } from '../api/auth'
import RetroModal from './RetroModal'
import './AccountMenu.css'

// The header's account button, and its window with Sign out and Delete my account.
export default function AccountMenu({ user, onSignedOut }) {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  function close() {
    setOpen(false)
    setConfirming(false)
    setMessage('')
  }

  // Sign out on the server first: the page can't clear the session cookie itself.
  async function handleSignOut() {
    setBusy(true)
    try {
      await signOut()
      onSignedOut()
    } catch {
      setMessage('Could not sign out. Check your connection and try again.')
      setBusy(false)
    }
  }

  async function handleDelete() {
    setBusy(true)
    try {
      await deleteAccount(user)
      onSignedOut()
    } catch (error) {
      setMessage(error.signedOut ? error.message : 'Could not delete your account. Please try again.')
      setBusy(false)
    }
  }

  return (
    <>
      <button type="button" className="account-button" title="Your account" onClick={() => setOpen(true)}>
        {user.name}
      </button>
      {open && (
        <RetroModal title="Your account" onClose={close}>
          <div className="od-form">
            {confirming ? (
              <>
                <p className="account-text">Delete your account? This can't be undone.</p>
                <button type="button" className="od-primary-btn" disabled={busy} onClick={handleDelete}>
                  Delete
                </button>
                <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                <p className="account-text">Signed in as {user.name}</p>
                <button type="button" className="od-primary-btn" disabled={busy} onClick={handleSignOut}>
                  Sign out
                </button>
                <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => setConfirming(true)}>
                  Delete my account
                </button>
              </>
            )}
            {message && (
              <p className="od-error" role="alert">
                {message}
              </p>
            )}
          </div>
        </RetroModal>
      )}
    </>
  )
}
