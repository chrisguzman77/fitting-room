
import { useRef, useState } from 'react'
import './MyCloset.css'
import { addItem, pendingId, removeItem } from '../closetStore'
import { removeBackground } from '../api/removeBackground'
import { cropToClothing } from '../cropToClothing'
import { CloseIcon, WindowControls } from '../components/WindowControls'
import RetroModal from '../components/RetroModal'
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
}

// status: 'idle' | 'processing' | 'done' | 'failed' | 'original' (user chose to keep the original)
const emptyPhoto = { file: null, original: '', status: 'idle', error: '', retryable: false }

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export default function MyCloset({ clothes, setClothes }) {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')

const [showUpload, setShowUpload] = useState(false)
const [uploadError, setUploadError] = useState('')
const [saving, setSaving] = useState(false)
const [removingId, setRemovingId] = useState(null)
// The piece waiting on the "are you sure?" pop-up.
const [confirmItem, setConfirmItem] = useState(null)
const [closetError, setClosetError] = useState('')

const [newItem, setNewItem] = useState(emptyItem)
const [photo, setPhoto] = useState(emptyPhoto)
// Bumped for every new attempt so a slow, older result can't replace a newer photo.
const photoRequest = useRef(0)
// The id of the item being saved, kept until it is saved so a retry doesn't make a second one.
const pendingItem = useRef({})

const filteredClothes = clothes.filter((item) => {
  const matchesCategory =
    category === 'all' || item.category === category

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
    (item.tags || []).some((tag) => tag.toLowerCase().includes(query))

  return matchesCategory && matchesSearch
})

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

  // Ignore extra clicks while the first save is still running.
  if (saving) return

  if (photo.status === 'processing') {
    setUploadError('Please wait for the background to finish removing.')
    return
  }

  if (photo.status === 'failed') {
    setUploadError('Choose Try Again or Keep Original Photo before saving.')
    return
  }

  if (!newItem.name.trim() || !newItem.image) {
    setUploadError('Please add a name and clothing photo.')
    return
  }

  const item = {
    name: newItem.name.trim(),
    category: newItem.category,
    color: newItem.color.trim().toLowerCase(),
    // Fabric weight doesn't apply to shoes.
    warmth: newItem.category === 'shoes' ? null : newItem.warmth,
    // Tags are no longer entered; older items keep theirs.
    tags: [],
    image: newItem.image,
    // false = the user chose to keep the original photo. Older items don't have this field.
    backgroundRemoved: newItem.backgroundRemoved,
    // true once the photo is cropped to the clothing. Older items don't have this field.
    cropped: newItem.cropped,
  }
  item.id = pendingId(pendingItem.current, item, 'item')

  setSaving(true)
  setUploadError('')

  let savedItem
  try {
    savedItem = await addItem(item)
  } catch {
    setUploadError('Could not save this item. Please try again.')
    return
  } finally {
    setSaving(false)
  }

  pendingItem.current.id = null
  setClothes((previous) => [...previous, savedItem])

  setSearch('')
  setCategory('all')
  setShowUpload(false)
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
  onClick={() => setShowUpload(true)}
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
              onClick={() => setCategory(item.value)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>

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
                {(item.tags || []).map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>

              <button
                className="clothing-remove-btn"
                type="button"
                onClick={() => openRemoveConfirm(item)}
                aria-label={`Remove ${item.name || item.category}`}
              >
                <img src={removeButtonImage} alt="" />
              </button>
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
      className="closet-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="closet-modal-title"
    >
      <div className="closet-modal-header">
        <strong id="closet-modal-title">
          ♡ Add to My Closet
        </strong>

        <button
          type="button"
          aria-label="Close upload window"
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
          ) : (
            // Procreate artwork with the words on it, so its alt text names the file picker.
            <img
              className="closet-upload-art"
              src={uploadButtonImage}
              alt="Upload clothing photo"
            />
          )}

          {photo.original && (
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
              onChange={(e) =>
                setNewItem({
                  ...newItem,
                  category: e.target.value,
                })
              }
            >
              <option value="top">Tops</option>
              <option value="bottom">Bottoms</option>
              <option value="dress">Dresses</option>
              <option value="shoes">Shoes</option>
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
          disabled={saving || photo.status === 'processing' || photo.status === 'failed'}
        >
          {photo.status === 'processing'
            ? 'Removing background…'
            : saving
              ? 'Saving…'
              : '♡ Save to Closet'}
        </button>
      </form>
    </div>
  </div>
)}

    </div>
  )
}
