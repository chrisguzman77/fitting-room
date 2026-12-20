import { useCallback, useEffect, useState } from 'react'
import { createAccount, getSignInOptions, getSignUpOptions, signIn } from '../api/auth'
import './RetroModal.css'
import './WelcomeScreen.css'

const MAX_NAME_LENGTH = 40
// The server's challenges last 5 minutes, so fetch a fresh one before that.
const REFRESH_MS = 4 * 60 * 1000
const CANCELLED = 'Face ID was cancelled.'
const GETTING_READY = 'Getting ready. Please tap again.'
const NOT_FETCHED = { options: null, error: null }
const BAD_NAME = 'Please enter a name (up to 40 characters).'
const NO_CONNECTION = "Can't reach Outfit Darling. Check your connection and try again."

function messageFor(error) {
  if (error?.name === 'NotAllowedError') return CANCELLED
  if (error?.fromServer) return error.message
  return "Face ID sign-in didn't work. Please try again."
}

// Tapped before the challenge arrived. If fetching it failed, say why.
function notReadyMessage(prefetchError) {
  if (!prefetchError) return GETTING_READY
  return prefetchError.fromServer ? prefetchError.message : NO_CONNECTION
}

// Safari opens Face ID only directly on a tap, so each one-time challenge is fetched before the tap.
// It's refreshed every 4 minutes while `active`, whenever the app comes back on screen (phones pause
// timers in the background), and with `refresh` after a failed attempt.
function usePrefetchedOptions(load, active) {
  const [prefetch, setPrefetch] = useState(NOT_FETCHED)
  const [round, setRound] = useState(0)

  useEffect(() => {
    if (!active) return undefined
    let cancelled = false
    const fetchOptions = () =>
      load().then(
        (options) => {
          if (!cancelled) setPrefetch({ options, error: null })
        },
        (error) => {
          if (!cancelled) setPrefetch({ options: null, error })
        },
      )
    // The challenge kept while the app was in the background may have expired.
    const onShow = () => {
      if (document.visibilityState !== 'visible') return
      setPrefetch(NOT_FETCHED)
      fetchOptions()
    }
    fetchOptions()
    const timer = setInterval(fetchOptions, REFRESH_MS)
    document.addEventListener('visibilitychange', onShow)
    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onShow)
      // A challenge kept while the other view shows may expire, so fetch a fresh one on return.
      setPrefetch(NOT_FETCHED)
    }
  }, [load, active, round])

  const refresh = useCallback(() => {
    setPrefetch(NOT_FETCHED)
    setRound((value) => value + 1)
  }, [])

  return [prefetch.options, prefetch.error, refresh]
}

export default function WelcomeScreen({ onSignedIn }) {
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [signInOptions, signInError, refreshSignIn] = usePrefetchedOptions(getSignInOptions, !creating)
  const [signUpOptions, signUpError, refreshSignUp] = usePrefetchedOptions(getSignUpOptions, creating)

  // Face ID must open within the tap, so nothing is awaited before signIn / createAccount.
  async function handleSignIn() {
    if (!signInOptions) {
      setMessage(notReadyMessage(signInError))
      refreshSignIn()
      return
    }
    setMessage('')
    setBusy(true)
    try {
      onSignedIn(await signIn(signInOptions))
    } catch (error) {
      setMessage(messageFor(error))
      refreshSignIn()
      setBusy(false)
    }
  }

  async function handleCreate(event) {
    event.preventDefault()
    const label = name.trim()
    if (!label || label.length > MAX_NAME_LENGTH) {
      setMessage(BAD_NAME)
      return
    }
    if (!signUpOptions) {
      setMessage(notReadyMessage(signUpError))
      refreshSignUp()
      return
    }
    setMessage('')
    setBusy(true)
    try {
      onSignedIn(await createAccount(label, signUpOptions))
    } catch (error) {
      setMessage(messageFor(error))
      refreshSignUp()
      setBusy(false)
    }
  }

  function switchTo(nextCreating) {
    setCreating(nextCreating)
    setMessage('')
  }

  // Cancelling Face ID, or tapping before the challenge arrives, isn't an error.
  const isNote = message === CANCELLED || message === GETTING_READY
  const messageLine = message && (
    <p className={isNote ? 'welcome-note' : 'od-error'} role={isNote ? 'status' : 'alert'}>
      {message}
    </p>
  )

  return (
    <main className="app-main welcome-main">
      <section className="od-modal welcome-window" aria-labelledby="welcome-title">
        <div className="od-modal-header">
          <strong id="welcome-title">Welcome to Outfit Darling</strong>
        </div>
        <div className="od-modal-body">
          {creating ? (
            <form className="od-form" onSubmit={handleCreate}>
              <label className="od-field">
                What should Darling call you?
                <input
                  name="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={MAX_NAME_LENGTH}
                  autoComplete="given-name"
                />
              </label>
              {messageLine}
              <button type="submit" className="od-primary-btn" disabled={busy}>
                Create account
              </button>
              <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => switchTo(false)}>
                Back
              </button>
            </form>
          ) : (
            <div className="od-form">
              <p className="welcome-intro">Sign in to use Outfit Darling. Face ID keeps it quick: there's no password to remember.</p>
              {messageLine}
              <button type="button" className="od-primary-btn" disabled={busy} onClick={handleSignIn}>
                Sign in with Face ID
              </button>
              <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => switchTo(true)}>
                Create my account
              </button>
            </div>
          )}
        </div>
      </section>
    </main>
  )
}
