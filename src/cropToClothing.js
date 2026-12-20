// Crops a background-removed clothing photo to the clothing itself. Background removal keeps the
// photo's full size, so without this the transparent edges make the clothing look small in its box.

// Fainter pixels are a haze left by background removal, not clothing.
const MIN_ALPHA = 8
// Room left around the clothing on each side, as a share of the clothing box's longer side.
const MARGIN = 0.03

// The box around the photo's visible pixels, padded by the margin and kept inside the photo.
// image is { width, height, data } with RGBA bytes, like the browser's ImageData. null when nothing shows.
export function clothingBox({ width, height, data }, { minAlpha = MIN_ALPHA, margin = MARGIN } = {}) {
  let left = width
  let right = -1
  let top = height
  let bottom = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] < minAlpha) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }
  }
  if (right < 0) return null
  const pad = Math.round(margin * Math.max(right - left + 1, bottom - top + 1))
  const x = Math.max(0, left - pad)
  const y = Math.max(0, top - pad)
  return { x, y, width: Math.min(width, right + pad + 1) - x, height: Math.min(height, bottom + pad + 1) - y }
}

// True for a saved piece whose photo hasn't been cropped yet. A kept original (backgroundRemoved: false)
// has no removed background; older pieces have no such field, so they are checked too.
export function needsCrop(item) {
  return (
    item.cropped !== true &&
    item.backgroundRemoved !== false &&
    typeof item.image === 'string' &&
    item.image.startsWith('data:image/')
  )
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not read the photo.'))
    image.src = dataUrl
  })
}

function drawingContext(canvas) {
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No canvas to draw the photo on.')
  return context
}

// Browser only (it uses canvas). Resolves to the photo cropped to its clothing, as WebP (PNG where the
// browser can't make WebP), or to the same data URL when the clothing already fills the photo.
// Throws when the photo can't be read, drawn or encoded, so callers keep the photo they have.
export async function cropToClothing(dataUrl) {
  const image = await loadImage(dataUrl)
  const width = image.naturalWidth
  const height = image.naturalHeight
  const whole = document.createElement('canvas')
  const cropped = document.createElement('canvas')
  try {
    whole.width = width
    whole.height = height
    const context = drawingContext(whole)
    context.drawImage(image, 0, 0)
    const box = clothingBox(context.getImageData(0, 0, width, height))
    // A cut-out always shows something. An iPhone out of canvas memory reads back a blank canvas, so
    // "nothing visible" means the photo couldn't be read; it is kept and tried again.
    if (!box) throw new Error('Nothing visible in the photo.')
    if (box.width === width && box.height === height) return dataUrl
    cropped.width = box.width
    cropped.height = box.height
    drawingContext(cropped).drawImage(whole, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height)
    const result = cropped.toDataURL('image/webp', 0.9)
    // A failed encode gives "data:," instead of throwing. It must never replace a saved photo.
    if (!result.startsWith('data:image/')) throw new Error('Could not save the cropped photo.')
    return result
  } finally {
    // Safari on iPhone caps the memory all canvases share; shrinking them to nothing frees theirs now.
    for (const canvas of [whole, cropped]) {
      canvas.width = 0
      canvas.height = 0
    }
  }
}
