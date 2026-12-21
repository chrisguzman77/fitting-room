
import { useEffect, useRef, useState } from 'react'
import './MyCloset.css'
import {
  addItem,
  addSubcategory,
  pendingId,
  removeItem,
  removeSubcategory,
  renameSubcategory,
  updateItem,
  withoutSubcategory,
} from '../closetStore'
import {
  PIECE_SUBCATEGORY_LIMIT,
  SUBCATEGORY_LIMIT,
  SUBCATEGORY_NAME_MAX,
  itemSubcategories,
  nameTaken,
  pieceFull,
  subcategoriesOf,
} from '../subcategories'
import { savePiece } from '../savePiece'
import { removeBackground } from '../api/removeBackground'
import { cropToClothing } from '../cropToClothing'
import { CloseIcon, WindowControls } from '../components/WindowControls'
import RetroModal from '../components/RetroModal'
import editButtonImage from '../assets/buttons/edit-button.png'
import removeButtonImage from '../assets/buttons/remove-button.png'
import uploadButtonImage from '../assets/buttons/upload_button.png'
import addClothingButtonImage from '../assets/buttons/add_clothing_button.png'

const categories = [
  { value: 'all', label: 'All' },
  { value: 'top', label: 'Tops' },
  { value: 'bottom', label: 'Bottoms' },
  { value: 'dress', label: 'Dresses' },
  { value: 'shoes', label: 'Shoes' },
]

// The saved values stay light / medium / warm so the outfit picker's weather matching keeps working.
const fabricWeights = [
  { value: 'light', label: 'Lightweight — airy and breathable' },
  { value: 'medium', label: 'Medium — everyday clothing' },
  { value: 'warm', label: 'Heavyweight — thick and insulating' },
]

const emptyItem = {
  name: '',
  category: 'top',
  color: '',
  warmth: 'medium',
  image: '',
  backgroundRemoved: false,
  cropped: false,
  // Ids of the person's own subcategories of this category.
  subcategories: [],
}

// status: 'idle' | 'processing' | 'done' | 'failed' | 'original' (user chose to keep the original)
const emptyPhoto = { file: null, original: '', status: 'idle', error: '', retryable: false }

const SAVE_FAILED = 'Could not save your changes. Please try again.'
const ALREADY_DELETED = 'That subcategory was already deleted.'

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

// A server answer or a lost connection says itself what went wrong; anything else gets `fallback`.
function errorText(error, fallback) {
  return error?.status || error?.offline ? error.message : fallback
}

// The checks the server makes on a subcategory name, so the answer comes at once. `exceptId` is the one
// being renamed; a rename never adds one, so the limit doesn't apply to it.
function subcategoryNameProblem(list, category, name, exceptId) {
  if (!name.trim()) return 'Please give the subcategory a name.'
  if (nameTaken(list, category, name, exceptId)) return 'You already have a subcategory with that name.'
  if (!exceptId && subcategoriesOf(list, category).length >= SUBCATEGORY_LIMIT) {
    return `You can have up to ${SUBCATEGORY_LIMIT} subcategories in each category.`
  }
  return ''
}

// The pop-up from a category's `＋` and `✎ Edit list`: rename, delete and add that category's subcategories.
function SubcategoryList({ category, label, subcategories, clothes, focusNew, onAdd, onRename, onRemove, onClose }) {
  const [newName, setNewName] = useState('')
  // { id, name } while a row is a name box.
  const [renaming, setRenaming] = useState(null)
  // The row asking "Delete …?".
  const [confirmingId, setConfirmingId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const newNameRef = useRef(null)
  // A row's buttons are gone while it is a name box or asks "Delete …?". When it shows them again,
  // focus goes back to the one it came from: { id, button: 'Rename' | 'Delete' }.
  const [returnTo, setReturnTo] = useState(null)
  // Bumped after an add or a delete: the button that had focus is gone or was busy, so the name box
  // takes it once the change shows.
  const [nameBoxFocus, setNameBoxFocus] = useState(0)

  const own = subcategoriesOf(subcategories, category)
  const full = own.length >= SUBCATEGORY_LIMIT

  useEffect(() => {
    if (!focusNew) return
    // After RetroModal has focused itself and noted where focus was, so closing still gives it back.
    const timer = setTimeout(() => newNameRef.current?.focus())
    return () => clearTimeout(timer)
  }, [focusNew])

  useEffect(() => {
    if (nameBoxFocus) newNameRef.current?.focus()
  }, [nameBoxFocus])

  // One change at a time. Returns what the change gave, or undefined if it failed: then it says why
  // here, and the pop-up stays open.
  async function run(change) {
    if (busy) return undefined
    setBusy(true)
    setError('')
    try {
      return await change()
    } catch (caught) {
      setError(errorText(caught, SAVE_FAILED))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  function focusNameBox() {
    setNameBoxFocus((count) => count + 1)
  }

  async function handleAdd(event) {
    event.preventDefault()
    const problem = subcategoryNameProblem(subcategories, category, newName)
    if (problem) {
      setError(problem)
      return
    }
    if (await run(() => onAdd(category, newName))) {
      setNewName('')
      focusNameBox()
    }
  }

  // A rename or delete gives false when the subcategory was already deleted on another device. It
  // leaves the list all the same, and this says so.
  async function handleRename(event) {
    event.preventDefault()
    const { id, name } = renaming
    const problem = subcategoryNameProblem(subcategories, category, name, id)
    if (problem) {
      setError(problem)
      return
    }
    const stillThere = await run(() => onRename(id, name))
    if (stillThere === undefined) return
    setRenaming(null)
    if (stillThere) {
      setReturnTo({ id, button: 'Rename' })
    } else {
      setError(ALREADY_DELETED)
      focusNameBox()
    }
  }

  async function handleRemove(id) {
    const stillThere = await run(() => onRemove(id))
    if (stillThere === undefined) return
    setConfirmingId(null)
    if (!stillThere) setError(ALREADY_DELETED)
    focusNameBox()
  }

  function startRename(subcategory) {
    setError('')
    setReturnTo(null)
    setConfirmingId(null)
    setRenaming({ id: subcategory.id, name: subcategory.name })
  }

  function startRemove(id) {
    setError('')
    setReturnTo(null)
    setRenaming(null)
    setConfirmingId(id)
  }

  function pieceCount(id) {
    const count = clothes.filter((item) => item.category === category && item.subcategories?.includes(id)).length
    return `${count} ${count === 1 ? 'piece' : 'pieces'}`
  }

  return (
    <RetroModal title={`♡ ${label} subcategories`} onClose={onClose}>
      <div className="od-form">
        {own.length === 0 ? (
          <p className="od-field-hint">No subcategories yet. Add one to sort your {label.toLowerCase()}.</p>
        ) : (
          <ul className="closet-subcategory-list">
            {own.map((subcategory) => (
              <li key={subcategory.id} className="closet-subcategory-row">
                {renaming?.id === subcategory.id ? (
                  <form className="closet-subcategory-rename" onSubmit={handleRename}>
                    <input
                      aria-label={`New name for ${subcategory.name}`}
                      maxLength={SUBCATEGORY_NAME_MAX}
                      value={renaming.name}
                      onChange={(event) => setRenaming({ ...renaming, name: event.target.value })}
                      autoFocus
                    />
                    <button type="submit" className="closet-subcategory-action" disabled={busy}>
                      Save
                    </button>
                    <button
                      type="button"
                      className="closet-subcategory-action"
                      disabled={busy}
                      onClick={() => {
                        setRenaming(null)
                        setReturnTo({ id: subcategory.id, button: 'Rename' })
                      }}
                    >
                      Cancel
                    </button>
                  </form>
                ) : confirmingId === subcategory.id ? (
                  <>
                    <span className="closet-subcategory-question">
                      Delete "{subcategory.name}"? Its pieces stay in your closet.
                    </span>
                    <button
                      type="button"
                      className="closet-subcategory-action closet-subcategory-danger"
                      disabled={busy}
                      onClick={() => handleRemove(subcategory.id)}
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      className="closet-subcategory-action"
                      disabled={busy}
                      onClick={() => {
                        setConfirmingId(null)
                        setReturnTo({ id: subcategory.id, button: 'Delete' })
                      }}
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <>
                    <strong className="closet-subcategory-name">{subcategory.name}</strong>
                    <span className="closet-subcategory-count">{pieceCount(subcategory.id)}</span>
                    <button
                      type="button"
                      className="closet-subcategory-action"
                      aria-label={`Rename ${subcategory.name}`}
                      disabled={busy}
                      autoFocus={returnTo?.id === subcategory.id && returnTo.button === 'Rename'}
                      onClick={() => startRename(subcategory)}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="closet-subcategory-action"
                      aria-label={`Delete ${subcategory.name}`}
                      disabled={busy}
                      autoFocus={returnTo?.id === subcategory.id && returnTo.button === 'Delete'}
                      onClick={() => startRemove(subcategory.id)}
                    >
                      Delete
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}

        <form className="closet-subcategory-new" onSubmit={handleAdd}>
          <input
            ref={newNameRef}
            aria-label={`New ${label} subcategory name`}
            placeholder="New subcategory name"
            maxLength={SUBCATEGORY_NAME_MAX}
            value={newName}
            disabled={full}
            onChange={(event) => setNewName(event.target.value)}
          />
          <button type="submit" className="od-primary-btn" disabled={full || busy}>
            Add
          </button>
        </form>
        {full && <p className="od-field-hint">You can have up to {SUBCATEGORY_LIMIT} subcategories in each category.</p>}
        {error && (
          <p className="od-error" role="alert">
            {error}
          </p>
        )}
        <p className="od-field-hint">Deleting a subcategory only takes pieces out of it. They stay in your closet.</p>
      </div>
    </RetroModal>
  )
}

export default function MyCloset({ clothes, setClothes, subcategories, setSubcategories }) {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  // 'all' or the id of one of the category's subcategories.
  const [subcategory, setSubcategory] = useState('all')
  // The category whose subcategories pop-up is open, and whether it opened from `＋`.
  const [listCategory, setListCategory] = useState(null)
  const [listFocusNew, setListFocusNew] = useState(false)

const [showUpload, setShowUpload] = useState(false)
const [uploadError, setUploadError] = useState('')
const [saving, setSaving] = useState(false)
const [removingId, setRemovingId] = useState(null)
// The piece waiting on the "are you sure?" pop-up.
const [confirmItem, setConfirmItem] = useState(null)
const [closetError, setClosetError] = useState('')

// The pop-up adds a piece, or with an id, edits that piece.
const [editingId, setEditingId] = useState(null)
const [newItem, setNewItem] = useState(emptyItem)
const [photo, setPhoto] = useState(emptyPhoto)
// The pop-up's `＋ New` name box: null while it is a chip.
const [newSubcategoryName, setNewSubcategoryName] = useState(null)
const [newSubcategoryError, setNewSubcategoryError] = useState('')
const [addingSubcategory, setAddingSubcategory] = useState(false)
// Set once `＋ New` has made a subcategory: its box is gone, so the chip takes focus back.
const [focusNewChip, setFocusNewChip] = useState(false)
// Bumped for every fresh draft in the pop-up (an Edit, an Add after an Edit, or after a save), so a save
// or a `＋ New` that finishes late only changes the draft it came from.
const popUpDraft = useRef(0)
const uploadDialog = useRef(null)
// Bumped for every new attempt so a slow, older result can't replace a newer photo.
const photoRequest = useRef(0)
// The id of the item being saved, kept until it is saved so a retry doesn't make a second one.
const pendingItem = useRef({})
// The same for a subcategory being made.
const pendingSubcategory = useRef({})

const shownCategory = categories.find((each) => each.value === category && each.value !== 'all')
const categorySubcategories = shownCategory ? subcategoriesOf(subcategories, category) : []
// A subcategory deleted while it was picked falls back to "All …".
const activeSubcategory = categorySubcategories.some((each) => each.id === subcategory) ? subcategory : 'all'
const editingItem = editingId === null ? null : clothes.find((item) => item.id === editingId)
const formSubcategories = subcategoriesOf(subcategories, newItem.category)
const formCategoryLabel = categories.find((each) => each.value === newItem.category)?.label
const formFull = pieceFull(newItem, subcategories)

// Like RetroModal, the pop-up takes focus when it opens and gives it back when it closes.
useEffect(() => {
  if (!showUpload) return
  const previousFocus = document.activeElement
  uploadDialog.current?.focus()
  return () => previousFocus?.focus?.()
}, [showUpload])

const filteredClothes = clothes.filter((item) => {
  const matchesCategory =
    category === 'all' || item.category === category
  const matchesSubcategory =
    activeSubcategory === 'all' || (item.subcategories || []).includes(activeSubcategory)

  const query = search.toLowerCase().trim()

  // Items saved by the older closet screen may have no name, color, or tags.
  const matchesSearch =
    (item.name || '').toLowerCase().includes(query) ||
    (item.color || '').toLowerCase().includes(query) ||
    item.category.toLowerCase().includes(query) ||
    (item.category === 'shoes' && query === 'shoe') ||
    (item.category === 'top' && query === 'tops') ||
    (item.category === 'bottom' && query === 'bottoms') ||
    (item.category === 'dress' && query === 'dresses') ||
    (item.category === 'accessory' && query === 'accessories') ||
    (item.tags || []).some((tag) => tag.toLowerCase().includes(query)) ||
    itemSubcategories(item, subcategories).some((each) => each.name.toLowerCase().includes(query))

  return matchesCategory && matchesSubcategory && matchesSearch
})

// Another category, or All, starts from all of its pieces.
function pickCategory(value) {
  setCategory(value)
  setSubcategory('all')
}

function openSubcategoryList(focusNew) {
  setListFocusNew(focusNew)
  setListCategory(category)
}

// Each change goes to the account first (closetStore), then shows here.
async function handleAddSubcategory(subcategoryCategory, name) {
  const record = { category: subcategoryCategory, name: name.trim() }
  record.id = pendingId(pendingSubcategory.current, record, 'subcat')
  const saved = await addSubcategory(record)
  pendingSubcategory.current.id = null
  setSubcategories((previous) => [...previous.filter((each) => each.id !== saved.id), saved])
  return saved
}

// A rename or delete gives false when the subcategory was already deleted on another device; it
// leaves the list all the same.
async function handleRenameSubcategory(id, name) {
  const saved = await renameSubcategory(id, name.trim())
  if (!saved) {
    forgetSubcategory(id)
    return false
  }
  setSubcategories((previous) => previous.map((each) => (each.id === id ? saved : each)))
  return true
}

async function handleRemoveSubcategory(id) {
  const removed = await removeSubcategory(id)
  forgetSubcategory(id)
  return removed
}

function forgetSubcategory(id) {
  setSubcategories((previous) => previous.filter((each) => each.id !== id))
  setClothes((previous) => previous.map((item) => withoutSubcategory(item, id)))
}

function openAdd() {
  setClosetError('')
  // A closed Add keeps its draft for next time, as before; what an edit left behind doesn't.
  if (editingId !== null) {
    popUpDraft.current++
    photoRequest.current++
    setEditingId(null)
    setNewItem(emptyItem)
    setPhoto(emptyPhoto)
    setUploadError('')
  }
  setNewSubcategoryName(null)
  setNewSubcategoryError('')
  setFocusNewChip(false)
  setShowUpload(true)
}

function openEdit(item) {
  popUpDraft.current++
  photoRequest.current++
  setClosetError('')
  setUploadError('')
  setEditingId(item.id)
  setNewItem({
    name: item.name || '',
    category: item.category,
    color: item.color || '',
    // Kept for switching a pair of shoes to clothing.
    warmth: item.warmth || 'medium',
    // A new photo only; without one the current photo stays.
    image: '',
    backgroundRemoved: false,
    cropped: false,
    subcategories: itemSubcategories(item, subcategories).map((each) => each.id),
  })
  setPhoto(emptyPhoto)
  setNewSubcategoryName(null)
  setNewSubcategoryError('')
  setFocusNewChip(false)
  setShowUpload(true)
}

function toggleSubcategory(id) {
  setNewItem((previous) => ({
    ...previous,
    subcategories: previous.subcategories.includes(id)
      ? previous.subcategories.filter((each) => each !== id)
      : [...previous.subcategories, id],
  }))
}

// `＋ New` in the pop-up makes the subcategory right away and turns it on for this piece.
async function handleAddSubcategoryHere() {
  if (addingSubcategory) return
  const draft = popUpDraft.current
  const subcategoryCategory = newItem.category
  const problem = subcategoryNameProblem(subcategories, subcategoryCategory, newSubcategoryName)
  if (problem) {
    setNewSubcategoryError(problem)
    return
  }
  setAddingSubcategory(true)
  setNewSubcategoryError('')
  try {
    const saved = await handleAddSubcategory(subcategoryCategory, newSubcategoryName)
    // A draft opened meanwhile keeps its own subcategories and name box.
    if (draft !== popUpDraft.current) return
    // Unless the piece moved to another category meanwhile, or is in as many as it can be.
    setNewItem((previous) =>
      previous.category === saved.category &&
      !previous.subcategories.includes(saved.id) &&
      !pieceFull(previous, subcategories)
        ? { ...previous, subcategories: [...previous.subcategories, saved.id] }
        : previous
    )
    setNewSubcategoryName(null)
    setFocusNewChip(true)
  } catch (error) {
    if (draft === popUpDraft.current) setNewSubcategoryError(errorText(error, SAVE_FAILED))
  } finally {
    setAddingSubcategory(false)
  }
}

async function runBackgroundRemoval(file) {
  const request = ++photoRequest.current

  // Nothing can be saved until the user has a processed image or picks the original.
  setNewItem((previous) => ({ ...previous, image: '', backgroundRemoved: false, cropped: false }))
  setPhoto((previous) => ({ ...previous, status: 'processing', error: '' }))

  try {
    const cutOut = await removeBackground(file)
    if (request !== photoRequest.current) return
    // Close the borders in on the clothing, so it looks bigger in its box.
    let image = cutOut
    let cropped = false
    try {
      image = await cropToClothing(cutOut)
      cropped = true
    } catch {
      // Keep the whole cut-out; the app crops it the next time it opens.
    }
    if (request !== photoRequest.current) return
    setNewItem((previous) => ({ ...previous, image, backgroundRemoved: true, cropped }))
    setPhoto((previous) => ({ ...previous, status: 'done' }))
  } catch (error) {
    if (request !== photoRequest.current) return
    setPhoto((previous) => ({
      ...previous,
      status: 'failed',
      error: error.message,
      retryable: error.retryable !== false,
    }))
  }
}

function keepOriginalPhoto() {
  photoRequest.current++
  setNewItem((previous) => ({ ...previous, image: photo.original, backgroundRemoved: false, cropped: false }))
  setPhoto((previous) => ({ ...previous, status: 'original' }))
}

async function handlePhotoUpload(event) {
  const file = event.target.files?.[0]
  // Clear the input so choosing the same photo again still starts a new attempt.
  event.target.value = ''
  if (!file) return

  if (!file.type.startsWith('image/')) {
    setUploadError('Please select an image.')
    return
  }

  // Phone photos are shrunk before upload, so only truly huge files are turned away.
  if (file.size > 20 * 1024 * 1024) {
    setUploadError('Please choose an image under 20 MB.')
    return
  }

  setUploadError('')

  let original
  try {
    original = await readFile(file)
  } catch {
    setUploadError('Could not read this image.')
    return
  }

  setPhoto({ ...emptyPhoto, file, original })
  runBackgroundRemoval(file)
}

async function handleSaveClothing(event) {
  event.preventDefault()

  // Ignore extra clicks while the first save is still running, and wait for a `＋ New` still being
  // made, so it lands on this piece.
  if (saving || addingSubcategory) return

  if (photo.status === 'processing') {
    setUploadError('Please wait for the background to finish removing.')
    return
  }

  if (photo.status === 'failed') {
    setUploadError('Choose Try Again or Keep Original Photo before saving.')
    return
  }

  // An edit keeps the current photo unless a new one was chosen.
  const editing = editingId !== null
  if (!newItem.name.trim() || (!editing && !newItem.image)) {
    setUploadError(editing ? 'Please add a name.' : 'Please add a name and clothing photo.')
    return
  }

  const item = {
    name: newItem.name.trim(),
    category: newItem.category,
    color: newItem.color.trim().toLowerCase(),
    // Fabric weight doesn't apply to shoes.
    warmth: newItem.category === 'shoes' ? null : newItem.warmth,
    // Only the chosen category's subcategories, in the order they were made.
    subcategories: itemSubcategories(newItem, subcategories).map((each) => each.id),
    // Tags are no longer entered; older items keep theirs.
    tags: [],
    image: newItem.image,
    // false = the user chose to keep the original photo. Older items don't have this field.
    backgroundRemoved: newItem.backgroundRemoved,
    // true once the photo is cropped to the clothing. Older items don't have this field.
    cropped: newItem.cropped,
  }

  // Whether this draft is still the one in the pop-up when the save finishes (see savePiece).
  const draft = popUpDraft.current
  const isShowing = () => draft === popUpDraft.current
  setUploadError('')

  if (editing) {
    await saveEdit(item, isShowing)
    return
  }

  item.id = pendingId(pendingItem.current, item, 'item')

  await savePiece(() => addItem(item), {
    saving: setSaving,
    isShowing,
    saved: (savedItem) => {
      pendingItem.current.id = null
      setClothes((previous) => [...previous, savedItem])
    },
    close: () => {
      setSearch('')
      setCategory('all')
      clearPopUp()
    },
    failed: (error) => setUploadError(errorText(error, 'Could not save this item. Please try again.')),
  })
}

// The server takes only what can be edited: the photo's flags go with a new photo only.
async function saveEdit(item, isShowing) {
  const id = editingId
  const changes = {
    name: item.name,
    category: item.category,
    color: item.color,
    warmth: item.warmth,
    subcategories: item.subcategories,
  }
  if (item.image) {
    changes.backgroundRemoved = item.backgroundRemoved
    changes.cropped = item.cropped
  }

  await savePiece(() => updateItem(id, changes, item.image), {
    saving: setSaving,
    isShowing,
    // The same id, so looks and plans keep the piece where it is.
    saved: (saved) => {
      if (saved) {
        setClothes((previous) => previous.map((each) => (each.id === id ? { ...each, ...saved } : each)))
      } else {
        setClothes((previous) => previous.filter((each) => each.id !== id))
        setClosetError('That piece was already removed.')
      }
    },
    close: clearPopUp,
    failed: (error) => setUploadError(errorText(error, SAVE_FAILED)),
  })
}

// After a save: the pop-up closes, and the next Add starts from a fresh, empty draft.
function clearPopUp() {
  popUpDraft.current++
  setShowUpload(false)
  setEditingId(null)
  setUploadError('')
  setNewItem(emptyItem)
  setPhoto(emptyPhoto)
}

function openRemoveConfirm(item) {
  setClosetError('')
  setConfirmItem(item)
}

function closeRemoveConfirm() {
  // Stay open while the removal is running.
  if (removingId) return
  setConfirmItem(null)
  setClosetError('')
}

async function handleRemove(id) {
  if (removingId) return

  setRemovingId(id)
  setClosetError('')

  try {
    await removeItem(id)
    setClothes((previous) => previous.filter((item) => item.id !== id))
    setConfirmItem(null)
  } catch {
    setClosetError('Could not remove this item. Please try again.')
  } finally {
    setRemovingId(null)
  }
}


  return (
    <div className="closet-window">
      <div className="closet-window-bar">
        <span>♡ MY WARDROBE ♡</span>
        <WindowControls />
      </div>

      <div className="closet-window-content">
        <div className="closet-top-row">
          <p>{clothes.length} pieces in your closet</p>

<button
  className="closet-add-btn"
  type="button"
  onClick={openAdd}
  aria-label="Add Clothing"
>
  <img
    className="closet-add-btn-image"
    src={addClothingButtonImage}
    alt=""
  />
</button>

        </div>

        <input
          className="closet-search"
          type="search"
          placeholder="Search your wardrobe..."
          aria-label="Search clothing"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />

        <div className="closet-categories">
          {categories.map((item) => (
            <button
              key={item.value}
              className={`closet-filter ${
                category === item.value ? 'selected' : ''
              }`}
              onClick={() => pickCategory(item.value)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>

        {shownCategory && (
          <div className="closet-subcategories" role="group" aria-label={`${shownCategory.label} subcategories`}>
            <span className="closet-subcategories-label" aria-hidden="true">
              {shownCategory.label.toUpperCase()} ›
            </span>
            <button
              className={`closet-filter ${activeSubcategory === 'all' ? 'selected' : ''}`}
              type="button"
              aria-pressed={activeSubcategory === 'all'}
              onClick={() => setSubcategory('all')}
            >
              All {shownCategory.label.toLowerCase()}
            </button>
            {categorySubcategories.map((each) => (
              <button
                key={each.id}
                className={`closet-filter ${activeSubcategory === each.id ? 'selected' : ''}`}
                type="button"
                aria-pressed={activeSubcategory === each.id}
                onClick={() => setSubcategory(each.id)}
              >
                {each.name}
              </button>
            ))}
            <button
              className="closet-filter closet-filter-add"
              type="button"
              aria-label={`Add a ${shownCategory.label} subcategory`}
              onClick={() => openSubcategoryList(true)}
            >
              ＋
            </button>
            <button className="closet-filter-edit" type="button" onClick={() => openSubcategoryList(false)}>
              ✎ Edit list
            </button>
          </div>
        )}

        {closetError && !confirmItem && (
          <p className="closet-upload-error" role="alert">
            {closetError}
          </p>
        )}

        <div className="closet-grid">
          {filteredClothes.map((item) => (
            <div className="clothing-card" key={item.id}>
              <div className="clothing-image">
                {item.image ? (
                  <img src={item.image} alt={item.name || item.category} />
                ) : (
                  <span aria-hidden="true">👗</span>
                )}
              </div>

              <h3>{item.name || item.category}</h3>
              <p>
                {item.category.toUpperCase()}
                {item.color && ` · ${item.color}`}
              </p>
              <div className="clothing-tags">
                {itemSubcategories(item, subcategories).map((each) => (
                  <span key={`subcategory-${each.id}`}>{each.name}</span>
                ))}
                {(item.tags || []).map((tag) => (
                  <span key={`tag-${tag}`}>{tag}</span>
                ))}
              </div>

              <div className="clothing-actions">
                <button
                  className="clothing-edit-btn"
                  type="button"
                  onClick={() => openEdit(item)}
                  aria-label={`Edit ${item.name || item.category}`}
                >
                  <img src={editButtonImage} alt="" />
                </button>
                <button
                  className="clothing-remove-btn"
                  type="button"
                  onClick={() => openRemoveConfirm(item)}
                  aria-label={`Remove ${item.name || item.category}`}
                >
                  <img src={removeButtonImage} alt="" />
                </button>
              </div>
            </div>
          ))}
        </div>

        {filteredClothes.length === 0 && (
          <p className="closet-empty">
            {clothes.length === 0
              ? 'Your closet is empty. Add your first piece! ♡'
              : 'No clothing matches your search. ♡'}
          </p>
        )}
      </div>

      {confirmItem && (
        <RetroModal title="♡ Remove this piece?" onClose={closeRemoveConfirm}>
          <div className="od-form">
            <div className="closet-confirm-photo">
              {confirmItem.image ? (
                <img src={confirmItem.image} alt="" />
              ) : (
                <span aria-hidden="true">👗</span>
              )}
            </div>
            <p className="od-field-hint">
              <strong>{confirmItem.name || confirmItem.category}</strong> leaves your closet for good. Saved looks
              and plans that use it will show it as removed.
            </p>
            {closetError && (
              <p className="od-error" role="alert">
                {closetError}
              </p>
            )}
            <button
              type="button"
              className="od-primary-btn"
              disabled={removingId !== null}
              onClick={() => handleRemove(confirmItem.id)}
            >
              {removingId !== null ? 'Removing…' : 'Yes, remove'}
            </button>
            <button
              type="button"
              className="od-secondary-btn"
              disabled={removingId !== null}
              onClick={closeRemoveConfirm}
            >
              Keep it
            </button>
          </div>
        </RetroModal>
      )}

{showUpload && (
  <div className="closet-modal-overlay">
    <div
      ref={uploadDialog}
      className="closet-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="closet-modal-title"
      tabIndex={-1}
    >
      <div className="closet-modal-header">
        <strong id="closet-modal-title">
          {editingId !== null ? '♡ Edit this piece' : '♡ Add to My Closet'}
        </strong>

        {/* Stays open while a save is running, as the Remove pop-up does. */}
        <button
          type="button"
          aria-label={editingId !== null ? 'Close edit window' : 'Close upload window'}
          disabled={saving}
          onClick={() => setShowUpload(false)}
        >
          <CloseIcon />
        </button>
      </div>

      <form
        className="closet-upload-form"
        onSubmit={handleSaveClothing}
      >
        <label
          className="closet-photo-upload"
          aria-busy={photo.status === 'processing'}
        >
          {photo.status === 'done' ? (
            <img
              className="closet-photo-transparent"
              src={newItem.image}
              alt="Clothing preview with the background removed"
            />
          ) : photo.original ? (
            <img
              className={photo.status === 'processing' ? 'closet-photo-processing' : ''}
              src={photo.original}
              alt="Original clothing photo"
            />
          ) : editingId !== null ? (
            // The piece's photo until a new one is chosen; one that hasn't downloaded yet is kept too.
            editingItem?.image ? (
              <img src={editingItem.image} alt="Current clothing photo" />
            ) : (
              <span className="closet-photo-placeholder" aria-hidden="true">👗</span>
            )
          ) : (
            // Procreate artwork with the words on it, so its alt text names the file picker.
            <img
              className="closet-upload-art"
              src={uploadButtonImage}
              alt="Upload clothing photo"
            />
          )}

          {(photo.original || editingId !== null) && (
            <span className="closet-field-hint">Tap to choose a different photo</span>
          )}

          <input
            type="file"
            accept="image/*"
            onChange={handlePhotoUpload}
          />
        </label>

        {photo.status === 'processing' && (
          <p className="closet-bg-status" role="status">
            <span className="closet-bg-spinner" aria-hidden="true" />
            Removing background...
          </p>
        )}

        {photo.status === 'done' && (
          <p className="closet-bg-status" role="status">
            ✓ Background removed! Check the preview, then save.
          </p>
        )}

        {photo.status === 'failed' && (
          <div className="closet-bg-panel">
            <p className="closet-upload-error" role="alert">
              {photo.error} Your photo hasn't been saved yet.
            </p>
            <div className="closet-bg-actions">
              {photo.retryable && (
                <button
                  className="closet-bg-btn"
                  type="button"
                  onClick={() => runBackgroundRemoval(photo.file)}
                >
                  Try Again
                </button>
              )}
              <button
                className="closet-bg-btn"
                type="button"
                onClick={keepOriginalPhoto}
              >
                Keep Original Photo
              </button>
            </div>
          </div>
        )}

        {photo.status === 'original' && (
          <div className="closet-bg-panel">
            <p className="closet-bg-status" role="status">
              Keeping the original photo. The background was not removed.
            </p>
            {photo.retryable && (
              <div className="closet-bg-actions">
                <button
                  className="closet-bg-btn"
                  type="button"
                  onClick={() => runBackgroundRemoval(photo.file)}
                >
                  Try Removing Again
                </button>
              </div>
            )}
          </div>
        )}

        <label>
          Clothing name
          <input
            required
            placeholder="e.g. Pink Cardigan"
            value={newItem.name}
            onChange={(e) =>
              setNewItem({
                ...newItem,
                name: e.target.value,
              })
            }
          />
        </label>

        <div className="closet-form-row">
          <label>
            Category
            <select
              value={newItem.category}
              onChange={(e) => {
                // Subcategories belong to a category, so the old one's are turned off.
                setNewItem({
                  ...newItem,
                  category: e.target.value,
                  subcategories: [],
                })
                setNewSubcategoryError('')
              }}
            >
              <option value="top">Tops</option>
              <option value="bottom">Bottoms</option>
              <option value="dress">Dresses</option>
              <option value="shoes">Shoes</option>
              {/* Older pieces may be accessories; they can stay one. */}
              {editingItem?.category === 'accessory' && <option value="accessory">Accessories</option>}
            </select>
          </label>

          <label>
            Fabric Weight
            {/* Shoes have no fabric weight. The choice is kept, so switching back restores it. */}
            <select
              value={newItem.category === 'shoes' ? '' : newItem.warmth}
              disabled={newItem.category === 'shoes'}
              aria-describedby={newItem.category === 'shoes' ? 'closet-weight-hint' : undefined}
              onChange={(e) =>
                setNewItem({
                  ...newItem,
                  warmth: e.target.value,
                })
              }
            >
              {newItem.category === 'shoes' && <option value="">—</option>}
              {fabricWeights.map((weight) => (
                <option key={weight.value} value={weight.value}>
                  {weight.label}
                </option>
              ))}
            </select>
            {newItem.category === 'shoes' && (
              <span id="closet-weight-hint" className="closet-field-hint">
                Not applicable to shoes.
              </span>
            )}
          </label>
        </div>

        {/* Accessories (older pieces only) have no subcategories. */}
        {newItem.category !== 'accessory' && (
          <fieldset className="closet-subcategory-field">
            <legend>Subcategories</legend>
            <div className="od-chip-row">
              {formSubcategories.map((each) => {
                const on = newItem.subcategories.includes(each.id)
                return (
                  <button
                    key={each.id}
                    type="button"
                    className="od-chip"
                    aria-pressed={on}
                    disabled={!on && formFull}
                    onClick={() => toggleSubcategory(each.id)}
                  >
                    {on && <span aria-hidden="true">✓ </span>}
                    {each.name}
                  </button>
                )
              })}
              {newSubcategoryName === null ? (
                <button
                  type="button"
                  className="od-chip closet-chip-new"
                  autoFocus={focusNewChip}
                  onClick={() => {
                    setNewSubcategoryName('')
                    setNewSubcategoryError('')
                  }}
                >
                  ＋ New
                </button>
              ) : (
                <span className="closet-new-subcategory">
                  <input
                    aria-label={`New ${formCategoryLabel} subcategory name`}
                    placeholder="New subcategory name"
                    maxLength={SUBCATEGORY_NAME_MAX}
                    value={newSubcategoryName}
                    onChange={(e) => setNewSubcategoryName(e.target.value)}
                    onKeyDown={(e) => {
                      // Enter adds the subcategory instead of saving the piece.
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleAddSubcategoryHere()
                      }
                    }}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="od-chip"
                    disabled={addingSubcategory}
                    onClick={handleAddSubcategoryHere}
                  >
                    {addingSubcategory ? 'Adding…' : 'Add'}
                  </button>
                </span>
              )}
            </div>
            {formFull && (
              <p className="closet-field-hint">A piece can be in up to {PIECE_SUBCATEGORY_LIMIT} subcategories.</p>
            )}
            {newSubcategoryError && (
              <p className="closet-upload-error" role="alert">
                {newSubcategoryError}
              </p>
            )}
          </fieldset>
        )}

        <label>
          Color
          <input
            placeholder="e.g. Pink"
            value={newItem.color}
            onChange={(e) =>
              setNewItem({
                ...newItem,
                color: e.target.value,
              })
            }
          />
        </label>

        {uploadError && (
          <p className="closet-upload-error" role="alert">
            {uploadError}
          </p>
        )}

        <button
          className="closet-save-btn"
          type="submit"
          disabled={saving || addingSubcategory || photo.status === 'processing' || photo.status === 'failed'}
        >
          {photo.status === 'processing'
            ? 'Removing background…'
            : saving
              ? 'Saving…'
              : editingId !== null
                ? '♡ Save changes'
                : '♡ Save to Closet'}
        </button>
      </form>
    </div>
  </div>
)}

      {listCategory && (
        <SubcategoryList
          key={listCategory}
          category={listCategory}
          label={categories.find((each) => each.value === listCategory).label}
          subcategories={subcategories}
          clothes={clothes}
          focusNew={listFocusNew}
          onAdd={handleAddSubcategory}
          onRename={handleRenameSubcategory}
          onRemove={handleRemoveSubcategory}
          onClose={() => setListCategory(null)}
        />
      )}

    </div>
  )
}
