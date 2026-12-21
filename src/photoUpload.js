// Turns a saved photo into one the server stores: a PNG, WebP or JPEG of at most 3 MB.

export const MAX_PHOTO_BYTES = 3 * 1024 * 1024
const STORED_TYPES = ['image/png', 'image/webp', 'image/jpeg']

// What to upload for a photo of this type and size: null for the photo as it is, otherwise redraw it as
// `type`, its longest side at most each of `sides` in turn until it fits. A kept original
// (not transparent) is a full phone photo with no see-through parts, so it always becomes a smaller JPEG.
export function photoPlan({ type, size, transparent }) {
  if (!transparent) return { type: 'image/jpeg', quality: 0.85, sides: [1000] }
  if (STORED_TYPES.includes(type) && size <= MAX_PHOTO_BYTES) return null
  return { type: 'image/png', sides: [1000, 700] }
}

// Decoded by hand: the site's Content-Security-Policy doesn't let fetch() read data: URLs.
export function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(',')
  const header = dataUrl.slice(0, comma)
  if (!header.startsWith('data:') || !header.endsWith(';base64')) throw new Error('Could not read the photo.')
  const binary = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return new Blob([bytes], { type: header.slice('data:'.length, -';base64'.length) })
}

export async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  // In pieces: String.fromCharCode can't take a whole photo's bytes as arguments at once.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  }
  return `data:${blob.type};base64,${btoa(binary)}`
}

// The photo's type from its first bytes, as the server checks it: PNG, JPEG or WebP, else null.
export function photoTypeOf(bytes) {
  const startsWith = (offset, signature) => signature.every((byte, index) => bytes[offset + index] === byte)
  if (startsWith(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(0, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  // "RIFF", four bytes of size, then "WEBP".
  if (startsWith(0, [0x52, 0x49, 0x46, 0x46]) && startsWith(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp'
  return null
}

// The saved photo exactly as it is, when the server would take it that way, else null. For when the
// canvas fails, say on an iPhone low on memory.
export async function photoAsIs(dataUrl) {
  let photo
  try {
    photo = dataUrlToBlob(dataUrl)
  } catch {
    return null
  }
  if (photo.size > MAX_PHOTO_BYTES) return null
  const type = photoTypeOf(new Uint8Array(await photo.slice(0, 12).arrayBuffer()))
  return type ? new Blob([photo], { type }) : null
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not read the photo.'))
    image.src = dataUrl
  })
}

async function redraw(image, side, { type, quality }) {
  const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  try {
    canvas.width = Math.round(image.naturalWidth * scale)
    canvas.height = Math.round(image.naturalHeight * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No canvas to draw the photo on.')
    // JPEG has no transparency, so see-through parts get a white backdrop instead of black.
    if (type === 'image/jpeg') {
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality))
    if (!blob) throw new Error('Could not save the photo.')
    return blob
  } finally {
    // Safari on iPhone caps the memory all canvases share; shrinking it to nothing frees it now.
    canvas.width = 0
    canvas.height = 0
  }
}

// Browser only (it uses canvas). Resolves to a Blob the server accepts, following photoPlan.
// transparent: false for a kept original (backgroundRemoved === false), true for a cut-out.
export async function preparePhoto(dataUrl, { transparent }) {
  const photo = dataUrlToBlob(dataUrl)
  const plan = photoPlan({ type: photo.type, size: photo.size, transparent })
  if (!plan) return photo
  const image = await loadImage(dataUrl)
  for (const side of plan.sides) {
    const redrawn = await redraw(image, side, plan)
    if (redrawn.size <= MAX_PHOTO_BYTES) return redrawn
  }
  throw new Error('This photo is too large to save.')
}
