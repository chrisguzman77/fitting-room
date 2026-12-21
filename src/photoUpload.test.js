import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_PHOTO_BYTES, blobToDataUrl, dataUrlToBlob, photoAsIs, photoPlan, photoTypeOf, preparePhoto } from './photoUpload'

const MB = 1024 * 1024

describe('photoPlan', () => {
  it('always shrinks a kept original to a JPEG of at most 1000 px', () => {
    const jpeg = { type: 'image/jpeg', quality: 0.85, sides: [1000] }
    expect(photoPlan({ type: 'image/jpeg', size: 200_000, transparent: false })).toEqual(jpeg)
    expect(photoPlan({ type: 'image/png', size: 5 * MB, transparent: false })).toEqual(jpeg)
    expect(photoPlan({ type: 'image/heic', size: 1 * MB, transparent: false })).toEqual(jpeg)
  })

  it('sends a PNG, WebP or JPEG cut-out of up to 3 MB as it is', () => {
    for (const type of ['image/png', 'image/webp', 'image/jpeg']) {
      expect(photoPlan({ type, size: 700_000, transparent: true })).toBeNull()
    }
    expect(photoPlan({ type: 'image/png', size: MAX_PHOTO_BYTES, transparent: true })).toBeNull()
  })

  it('redraws a cut-out that is too big or another type as PNG at 1000 px, then 700 px', () => {
    const png = { type: 'image/png', sides: [1000, 700] }
    expect(photoPlan({ type: 'image/png', size: MAX_PHOTO_BYTES + 1, transparent: true })).toEqual(png)
    expect(photoPlan({ type: 'image/gif', size: 100_000, transparent: true })).toEqual(png)
  })
})

describe('dataUrlToBlob and blobToDataUrl', () => {
  it('turn a data URL into its bytes and back', async () => {
    const dataUrl = 'data:image/webp;base64,UklGRg=='
    const blob = dataUrlToBlob(dataUrl)
    expect(blob.type).toBe('image/webp')
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0x52, 0x49, 0x46, 0x46])
    expect(await blobToDataUrl(blob)).toBe(dataUrl)
  })

  it('handle a photo-sized blob', async () => {
    const bytes = new Uint8Array(MB).map((_, index) => index % 251)
    const back = dataUrlToBlob(await blobToDataUrl(new Blob([bytes], { type: 'image/png' })))
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(bytes)
  })

  it('refuses anything that is not a base64 data URL', () => {
    expect(() => dataUrlToBlob('')).toThrow()
    expect(() => dataUrlToBlob('https://example.com/shirt.png')).toThrow()
  })
})

const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_START = [0xff, 0xd8, 0xff, 0xe0]
const WEBP_START = [0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]

describe('photoTypeOf', () => {
  it('tells PNG, JPEG and WebP from their first bytes, like the server', () => {
    expect(photoTypeOf(new Uint8Array(PNG_START))).toBe('image/png')
    expect(photoTypeOf(new Uint8Array(JPEG_START))).toBe('image/jpeg')
    expect(photoTypeOf(new Uint8Array(WEBP_START))).toBe('image/webp')
  })

  it('is null for anything else', () => {
    expect(photoTypeOf(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull()
    expect(photoTypeOf(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x41, 0x56, 0x49, 0x20]))).toBeNull()
    expect(photoTypeOf(new Uint8Array([]))).toBeNull()
  })
})

describe('photoAsIs', () => {
  const dataUrl = async (bytes, type = 'image/png') => blobToDataUrl(new Blob([new Uint8Array(bytes)], { type }))

  it('gives the saved photo as it is when the server would take it, typed by its bytes', async () => {
    const photo = await photoAsIs(await dataUrl([...JPEG_START, 9, 9], 'image/png'))
    expect(photo.type).toBe('image/jpeg')
    expect([...new Uint8Array(await photo.arrayBuffer())]).toEqual([...JPEG_START, 9, 9])
    expect((await photoAsIs(await dataUrl(WEBP_START, 'image/webp'))).type).toBe('image/webp')
  })

  it('takes up to exactly 3 MB', async () => {
    const bytes = new Uint8Array(MAX_PHOTO_BYTES)
    bytes.set(PNG_START)
    expect((await photoAsIs(await blobToDataUrl(new Blob([bytes], { type: 'image/png' })))).size).toBe(MAX_PHOTO_BYTES)
    const over = new Uint8Array(MAX_PHOTO_BYTES + 1)
    over.set(PNG_START)
    expect(await photoAsIs(await blobToDataUrl(new Blob([over], { type: 'image/png' })))).toBeNull()
  })

  it('is null for a missing or unreadable photo, or another type', async () => {
    expect(await photoAsIs(undefined)).toBeNull()
    expect(await photoAsIs('https://example.com/shirt.png')).toBeNull()
    expect(await photoAsIs(await dataUrl([0x47, 0x49, 0x46, 0x38], 'image/gif'))).toBeNull()
  })
})

describe('preparePhoto', () => {
  // A stand-in browser: the photo loads at the given size, and each encode gives a blob of the next size
  // in `sizes`. Records every canvas and each encode's [width, height, type, quality].
  function fakeBrowser({ width, height, sizes = [100] }) {
    const canvases = []
    const encodes = []
    vi.stubGlobal('Image', class {
      set src(value) {
        this.naturalWidth = width
        this.naturalHeight = height
        queueMicrotask(() => this.onload())
      }
    })
    vi.stubGlobal('document', {
      createElement: () => {
        const canvas = {
          width: 0,
          height: 0,
          fills: 0,
          getContext: () => ({ fillRect: () => (canvas.fills += 1), drawImage() {} }),
          toBlob(callback, type, quality) {
            encodes.push([this.width, this.height, type, quality])
            callback(new Blob([new Uint8Array(sizes.shift())], { type }))
          },
        }
        canvases.push(canvas)
        return canvas
      },
    })
    return { canvases, encodes }
  }

  afterEach(() => vi.unstubAllGlobals())

  it('gives back a small cut-out as it is, without drawing it', async () => {
    const browser = fakeBrowser({ width: 800, height: 600 })
    const blob = await preparePhoto('data:image/png;base64,iVBORw==', { transparent: true })
    expect(blob.type).toBe('image/png')
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(browser.canvases).toEqual([])
  })

  it('shrinks a kept original to a JPEG on white, and frees the canvas', async () => {
    const browser = fakeBrowser({ width: 3000, height: 4000, sizes: [400_000] })
    const blob = await preparePhoto('data:image/jpeg;base64,/9j/4A==', { transparent: false })
    expect(blob.type).toBe('image/jpeg')
    expect(browser.encodes).toEqual([[750, 1000, 'image/jpeg', 0.85]])
    expect(browser.canvases[0].fills).toBe(1)
    expect(browser.canvases.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true)
  })

  it('never enlarges a small kept original', async () => {
    const browser = fakeBrowser({ width: 640, height: 480, sizes: [50_000] })
    await preparePhoto('data:image/jpeg;base64,/9j/4A==', { transparent: false })
    expect(browser.encodes).toEqual([[640, 480, 'image/jpeg', 0.85]])
  })

  it('redraws a cut-out of another type as PNG, and tries 700 px when 1000 px is still too big', async () => {
    const browser = fakeBrowser({ width: 2000, height: 1000, sizes: [MAX_PHOTO_BYTES + 1, 2 * MB] })
    const blob = await preparePhoto('data:image/gif;base64,R0lGOA==', { transparent: true })
    expect(blob.size).toBe(2 * MB)
    expect(browser.encodes).toEqual([
      [1000, 500, 'image/png', undefined],
      [700, 350, 'image/png', undefined],
    ])
    expect(browser.canvases[0].fills).toBe(0)
  })

  it('throws when even 700 px is too big, or the encode fails', async () => {
    fakeBrowser({ width: 2000, height: 2000, sizes: [4 * MB, 4 * MB] })
    await expect(preparePhoto('data:image/gif;base64,R0lGOA==', { transparent: true })).rejects.toThrow()

    fakeBrowser({ width: 2000, height: 2000 })
    document.createElement = () => ({ getContext: () => ({ drawImage() {} }), toBlob: (callback) => callback(null) })
    await expect(preparePhoto('data:image/gif;base64,R0lGOA==', { transparent: true })).rejects.toThrow()
  })
})
