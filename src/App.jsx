
import MyCloset from './pages/MyCloset'
import StyleMe from './pages/StyleMe'
import MyWeek from './pages/MyWeek'
import { useEffect, useState } from 'react'
import {
  addPlan,
  removeLook,
  removePlan,
  saveLook,
  updatePlan,
} from './closetStore'
import { openCloset } from './openCloset'
import { normalizeOutfit } from './outfit'
import './App.css'
import { getMe } from './api/auth'
import { onOffline, onOnline, onSignedOut } from './api/config'
import AccountMenu from './components/AccountMenu'
import WelcomeScreen from './components/WelcomeScreen'
import fittingRoomTitle from './assets/branding/fitting-room-title.png'
import lookbookLabel from './assets/navigation/lookbook.png'
import myWeekLabel from './assets/navigation/my_week.png'
import styleMeLabel from './assets/navigation/style_me.png'
import myClosetLabel from './assets/navigation/my_closet.png'
import flowerDecor from './assets/branding/flower_decor.png'
import myClosetIcon from './assets/navigation/my_closet_icon.png'
import styleMeIcon from './assets/navigation/style_me_icon.png'
import myWeekIcon from './assets/navigation/my_week_icon.png'
import lookbookIcon from './assets/navigation/lookbook_icon.png'
import LookbookGrid from './pages/MyLooks'

const tabs = [
  { id: 'closet', label: 'My Closet', icon: '👚', image: myClosetLabel, iconImage: myClosetIcon },
  { id: 'style', label: 'Style Me', icon: '✨', image: styleMeLabel, iconImage: styleMeIcon },
  { id: 'planner', label: 'My Week', icon: '📅', image: myWeekLabel, iconImage: myWeekIcon},
  { id: 'saved', label: 'Lookbook', icon: '♡', image: lookbookLabel, iconImage: lookbookIcon },
]

const emptyDraft = { mode: 'separates', picks: {}, accessories: [], editingPlan: null, planDate: null }

// Each page's small heading and Procreate title artwork, with the floral flourish
// at the right, spanning from the top of the heading to the bottom of the title.
function PageTitle({ eyebrow, src, alt }) {
  return (
    <div className="page-heading">
      <p className="eyebrow">{eyebrow}</p>
      <h2 className="page-title">
        <img src={src} alt={alt} className="page-title-image" />
      </h2>
      <img src={flowerDecor} alt="" className="page-title-decor" />
    </div>
  )
}

function App() {
  const [activeTab, setActiveTab] = useState('closet')
  const [closet, setCloset] = useState([])
  // Lookbook favorites, My Week plans and My Closet's subcategories live here too, so every page sees
  // changes immediately.
  const [looks, setLooks] = useState([])
  const [plans, setPlans] = useState([])
  const [subcategories, setSubcategories] = useState([])
  const [closetLoading, setClosetLoading] = useState(true)
  const [closetError, setClosetError] = useState('')
  // { done, total } while the phone's closet from before moves into the account (total null until known).
  const [moving, setMoving] = useState(null)
  // The move stopped (say, no connection): the pages still show, with a notice and Try again.
  const [moveFailed, setMoveFailed] = useState(false)
  // True while the last request couldn't reach the server.
  const [offline, setOffline] = useState(false)
  // Bumped by Try again, so the closet opens again.
  const [openAttempt, setOpenAttempt] = useState(0)
  // The outfit on Style Me's dressing room. Kept here so it survives switching tabs,
  // and so My Week / Lookbook can open an outfit in Style Me.
  const [styleDraft, setStyleDraft] = useState(emptyDraft)

  // Who is signed in: 'checking' until GET /api/me answers, then 'signed-in' (with the user),
  // 'signed-out', or 'offline' (no connection: the app opens with what's on the phone).
  const [account, setAccount] = useState({ status: 'checking' })

  useEffect(() => {
    let cancelled = false
    getMe().then((result) => {
      if (cancelled) return
      setAccount(result)
      // The server couldn't be reached, so say so before a change fails.
      if (result.status === 'offline') setOffline(true)
    })
    // Any request answered "please sign in" brings back the welcome window.
    onSignedOut(() => setAccount({ status: 'signed-out' }))
    // The offline banner shows while requests can't reach the server, and hides on the next answer.
    onOffline(() => setOffline(true))
    onOnline(() => setOffline(false))
    const backOnline = () => setOffline(false)
    window.addEventListener('online', backOnline)
    return () => {
      cancelled = true
      onSignedOut(() => {})
      onOffline(() => {})
      onOnline(() => {})
      window.removeEventListener('online', backOnline)
    }
  }, [])

  // Opened while offline: ask again who is signed in when the connection comes back, or once when a
  // request first gets an answer (server trouble or a slow answer fires no `online` event).
  useEffect(() => {
    if (account.status !== 'offline') return
    let cancelled = false
    let askedOnAnswer = false
    function recheck() {
      getMe().then((result) => {
        if (cancelled) return
        if (result.status !== 'offline') setAccount(result)
        // Still offline: a later answer may check again.
        else askedOnAnswer = false
      })
    }
    onOnline(() => {
      setOffline(false)
      if (askedOnAnswer) return
      askedOnAnswer = true
      recheck()
    })
    window.addEventListener('online', recheck)
    return () => {
      cancelled = true
      onOnline(() => setOffline(false))
      window.removeEventListener('online', recheck)
    }
  }, [account.status])

  // The next account on this phone starts with an empty dressing room, not the last one's plan.
  const [seenStatus, setSeenStatus] = useState(account.status)
  if (seenStatus !== account.status) {
    setSeenStatus(account.status)
    if (account.status === 'signed-out') setStyleDraft(emptyDraft)
  }

  // Open the signed-in account's closet (offline: the last account's on this phone), moving the phone's
  // closet from before into it first. openCloset.js decides; this shows what it says.
  useEffect(() => {
    if (account.status === 'checking') return
    let cancelled = false
    openCloset(account, {
      closet: (shown) => {
        setCloset(shown?.items || [])
        setLooks(shown?.looks || [])
        setPlans(shown?.plans || [])
        setSubcategories(shown?.subcategories || [])
        setClosetLoading(!shown)
        setClosetError('')
      },
      moving: setMoving,
      moveFailed: setMoveFailed,
      error: (message) => {
        setClosetError(message)
        setClosetLoading(false)
      },
      isCancelled: () => cancelled,
    })
    return () => {
      cancelled = true
    }
  }, [account, openAttempt])

  function retryLoadCloset() {
    setClosetLoading(true)
    setClosetError('')
    setOpenAttempt((attempt) => attempt + 1)
  }

  function retryMove() {
    setMoveFailed(false)
    setOpenAttempt((attempt) => attempt + 1)
  }

  // Each change is saved to the account (and the phone copy) first, then shown, so the screen never
  // shows unsaved data.
  async function handleSaveLook(look) {
    const saved = await saveLook(look)
    setLooks((previous) => [...previous, saved])
    return saved
  }

  async function handleRemoveLook(id) {
    await removeLook(id)
    setLooks((previous) => previous.filter((look) => look.id !== id))
  }

  async function handleAddPlan(plan) {
    const saved = await addPlan(plan)
    setPlans((previous) => [...previous, saved])
    return saved
  }

  async function handleUpdatePlan(id, changes) {
    const updated = await updatePlan(id, changes)
    if (updated) setPlans((previous) => previous.map((plan) => (plan.id === id ? updated : plan)))
    return updated
  }

  async function handleRemovePlan(id) {
    await removePlan(id)
    setPlans((previous) => previous.filter((plan) => plan.id !== id))
    setStyleDraft((previous) => (previous.editingPlan?.id === id ? { ...previous, editingPlan: null } : previous))
  }

  // Put an outfit on the Style Me dressing room and switch to it.
  function openInStyleMe({ outfit, editingPlan = null, planDate = null }) {
    setStyleDraft((previous) => {
      if (!outfit) return { ...previous, editingPlan, planDate }
      const normalized = normalizeOutfit(outfit)
      return {
        mode: normalized.type,
        picks: { ...previous.picks, top: normalized.top, bottom: normalized.bottom, dress: normalized.dress, shoes: normalized.shoes },
        accessories: normalized.accessories,
        editingPlan,
        planDate,
      }
    })
    setActiveTab('style')
  }

  // Same gate on every page: wait for saved data so new saves can't race the initial load.
  function whenLoaded(content) {
    if (moving) {
      return (
        <div className="placeholder-card" role="status">
          <p>
            Moving your closet to your account…
            {moving.total !== null && ` ${moving.done} of ${moving.total}`}
          </p>
        </div>
      )
    }
    if (closetLoading) {
      return (
        <div className="placeholder-card">
          <p>Opening your wardrobe…</p>
        </div>
      )
    }
    if (closetError) {
      return (
        <div className="placeholder-card" role="alert">
          <p>{closetError}</p>
          <button type="button" onClick={retryLoadCloset}>
            Try again
          </button>
        </div>
      )
    }
    return (
      <>
        {moveFailed && (
          <div className="move-notice" role="alert">
            <p>Couldn't finish moving your closet.</p>
            <button type="button" onClick={retryMove}>
              Try again
            </button>
          </div>
        )}
        {content}
      </>
    )
  }

  if (account.status === 'checking') return null

  return (
    <div className="app-shell">
      {/* Title artwork with the subtitle centered underneath. The cat mascot (pwa-192x192.png)
          is no longer shown here but is still the favicon and app icon. */}
      <header className="app-header">
        {/* Decorative flowers on both sides; the left one is mirrored in CSS. Hidden on phones. */}
        <img src={flowerDecor} alt="" className="app-header-decor app-header-decor-left" />
        <div className="app-header-brand">
          <h1 className="title-wrap">
            <img
              src={fittingRoomTitle}
              alt="The Fitting Room"
              className="title-image"
            />
          </h1>
          <p className="eyebrow app-header-subtitle">YOUR DIGITAL WARDROBE</p>
        </div>
        <img src={flowerDecor} alt="" className="app-header-decor" />
        {account.status === 'signed-in' && (
          <AccountMenu user={account.user} onSignedOut={() => setAccount({ status: 'signed-out' })} />
        )}
      </header>

      {offline && (
        <p className="offline-banner" role="status">
          You're offline. You can look around; changes need a connection.
        </p>
      )}

      {account.status === 'signed-out' ? (
        <WelcomeScreen onSignedIn={(user) => setAccount({ status: 'signed-in', user })} />
      ) : (
        <>
      <main className="app-main">
        {activeTab === 'closet' && (
          <section className="page">
            <PageTitle eyebrow="WELCOME TO YOUR WARDROBE" src={myClosetLabel} alt="My Closet" />
            <p>All your favorite pieces, in one little place.</p>

            {whenLoaded(
              <MyCloset
                clothes={closet}
                setClothes={setCloset}
                subcategories={subcategories}
                setSubcategories={setSubcategories}
              />
            )}
          </section>
        )}

        {activeTab === 'style' && (
          <section className="page">
            <PageTitle eyebrow="LET'S GET DRESSED" src={styleMeLabel} alt="Style Me" />
            <p>Ask Darling for a look, pick a vibe, or flip through your pieces.</p>

            {whenLoaded(
              <StyleMe
                closet={closet}
                subcategories={subcategories}
                looks={looks}
                draft={styleDraft}
                setDraft={setStyleDraft}
                onSaveLook={handleSaveLook}
                onAddPlan={handleAddPlan}
                onUpdatePlan={handleUpdatePlan}
                onGoTo={setActiveTab}
              />
            )}
          </section>
        )}

        {activeTab === 'saved' && (
          <section className="page">
            <PageTitle eyebrow="THE LOOKBOOK" src={lookbookLabel} alt="Lookbook" />
            <p>Keep the outfits you love.</p>

            {/* The Lookbook shows its own empty state only when nothing is saved. */}
            {whenLoaded(
              <LookbookGrid
                closet={closet}
                looks={looks}
                onRemoveLook={handleRemoveLook}
                onAddPlan={handleAddPlan}
                onRestyle={(outfit) => openInStyleMe({ outfit })}
                onGoTo={setActiveTab}
              />
            )}
          </section>
        )}

        
{activeTab === 'planner' && (
  <section className="page">
    <PageTitle eyebrow="YOUR WEEKLY LOOKBOOK" src={myWeekLabel} alt="My Week" />
    <p>Seven days, seven looks. Plan what to wear!</p>

    {whenLoaded(
      <MyWeek
        closet={closet}
        looks={looks}
        plans={plans}
        onAddPlan={handleAddPlan}
        onUpdatePlan={handleUpdatePlan}
        onRemovePlan={handleRemovePlan}
        onEditOutfit={(plan) => openInStyleMe({ outfit: plan.outfit, editingPlan: plan })}
        onBuildForDate={(date) => openInStyleMe({ planDate: date })}
      />
    )}
  </section>
)}

      </main>

      <nav className="bottom-nav" aria-label="Main navigation">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`nav-item ${activeTab === tab.id ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
            aria-current={activeTab === tab.id ? 'page' : undefined}
          >
            
{tab.iconImage ? (
  <img
    src={tab.iconImage}
    alt=""
    className="nav-icon-image"
  />
) : (
  <span className="nav-icon">{tab.icon}</span>
)}

            {tab.image ? (
  <img
    src={tab.image}
    alt=""
    className="nav-label-image"
  />
) : (
  <span>{tab.label}</span>
)}
          </button>
        ))}
      </nav>
        </>
      )}
    </div>
  )
}

export default App


