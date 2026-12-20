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

// Browser only (it uses canvas). Resolves to the photo cropped to its clothing, as WebP (PNG where the
// browser can't make WebP), or to the same data URL when there's nothing to crop.
export async function cropToClothing(dataUrl) {
  const image = await loadImage(dataUrl)
  const width = image.naturalWidth
  const height = image.naturalHeight
  const whole = document.createElement('canvas')
  whole.width = width
  whole.height = height
  const context = whole.getContext('2d')
  context.drawImage(image, 0, 0)
  const box = clothingBox(context.getImageData(0, 0, width, height))
  if (!box || (box.width === width && box.height === height)) return dataUrl
  const cropped = document.createElement('canvas')
  cropped.width = box.width
  cropped.height = box.height
  cropped.getContext('2d').drawImage(whole, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height)
  return cropped.toDataURL('image/webp', 0.9)
}
