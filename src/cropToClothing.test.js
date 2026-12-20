import { describe, expect, it } from 'vitest'
import { clothingBox, needsCrop } from './cropToClothing'

// A made-up photo, fully transparent: width × height RGBA pixels.
function photo(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) }
}

// Set the alpha of every pixel in the rectangle from (x, y), w wide and h tall.
function paint(image, x, y, w, h, alpha = 255) {
  for (let row = y; row < y + h; row += 1) {
    for (let col = x; col < x + w; col += 1) image.data[(row * image.width + col) * 4 + 3] = alpha
  }
  return image
}

describe('clothingBox', () => {
  it('hugs the visible pixels plus 3% of their longer side', () => {
    // A 100×50 piece: margin round(0.03 × 100) = 3 on every side.
    expect(clothingBox(paint(photo(200, 200), 50, 40, 100, 50))).toEqual({ x: 47, y: 37, width: 106, height: 56 })
  })

  it('ignores pixels fainter than alpha 8, but counts alpha 8', () => {
    const image = paint(photo(200, 200), 50, 40, 100, 50)
    paint(image, 0, 0, 1, 1, 7)
    paint(image, 199, 199, 1, 1, 7)
    expect(clothingBox(image)).toEqual({ x: 47, y: 37, width: 106, height: 56 })
    // One alpha-8 pixel at (10, 10) widens the box to 10..149 × 10..89: margin round(0.03 × 140) = 4.
    paint(image, 10, 10, 1, 1, 8)
    expect(clothingBox(image)).toEqual({ x: 6, y: 6, width: 148, height: 88 })
  })

  it('keeps the margin inside the photo', () => {
    // Touching the left and top edges.
    expect(clothingBox(paint(photo(120, 110), 0, 0, 100, 100))).toEqual({ x: 0, y: 0, width: 103, height: 103 })
    // Touching the right and bottom edges.
    expect(clothingBox(paint(photo(120, 110), 20, 10, 100, 100))).toEqual({ x: 17, y: 7, width: 103, height: 103 })
  })

  it('is null when nothing is visible', () => {
    expect(clothingBox(photo(40, 30))).toBeNull()
  })

  it('is the whole photo when every pixel is visible', () => {
    expect(clothingBox(paint(photo(30, 20), 0, 0, 30, 20))).toEqual({ x: 0, y: 0, width: 30, height: 20 })
  })
})

describe('needsCrop', () => {
  const dataUrl = 'data:image/webp;base64,AAAA'

  it('is true for a background-removed photo, and for older items without the field', () => {
    expect(needsCrop({ backgroundRemoved: true, image: dataUrl })).toBe(true)
    expect(needsCrop({ image: 'data:image/png;base64,AAAA' })).toBe(true)
  })

  it('is false once cropped, for a kept original, and without a data URL', () => {
    expect(needsCrop({ backgroundRemoved: true, cropped: true, image: dataUrl })).toBe(false)
    expect(needsCrop({ backgroundRemoved: false, image: dataUrl })).toBe(false)
    expect(needsCrop({ backgroundRemoved: true, image: '' })).toBe(false)
    expect(needsCrop({ image: 'https://example.com/shirt.png' })).toBe(false)
    expect(needsCrop({ backgroundRemoved: true })).toBe(false)
  })
})
