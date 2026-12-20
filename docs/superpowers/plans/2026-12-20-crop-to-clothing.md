# Crop Photos to the Clothing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Crop every background-removed clothing photo to the clothing (new uploads right away, saved clothes once on the next app open), so pieces look bigger in their boxes.

**Architecture:**
- A pure function finds the box around the photo's visible pixels and is tested in Node.
- A small browser wrapper draws the photo on a canvas, crops it and re-encodes it.
- My Closet crops each new cut-out before the preview.
- App.jsx makes a one-time pass over saved items, using a new `updateItem` in closetStore.

**Tech Stack:** React 19, Vite 8, idb-keyval, Vitest 5 (Node environment), canvas.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-12-20-crop-to-clothing-design.md`.
- Box: pixels with alpha 8 or more. Margin: 3% of the box's longer side on each side, kept inside the photo.
- If nothing is visible, or the box fills the whole photo, return the same data URL, not re-encoded.
- Otherwise encode `image/webp` at quality 0.9. A PNG result, from browsers that can't make WebP, is kept.
- An item needs a crop when all of these are true:
  - `cropped !== true`;
  - `backgroundRemoved !== false`;
  - its image is a `data:image/` URL.
- Saved items get `cropped: true` once cropped.
- A failed crop is silent:
  - a new upload keeps the whole cut-out;
  - a saved item is left as it is and tried again on the next app open.
- No new dependencies. Don't touch `worker/`.
- File style: `closetStore.js` uses semicolons. `App.jsx`, `MyCloset.jsx` and the new files don't.
- `MyCloset.jsx` has CRLF line endings; keep them.
- `npm test`, `npm run lint`, `npm run typecheck` and `npm run build` pass. The existing 55 tests keep passing.
- Commits end with the trailer `Co-Authored-By: <your model name> <noreply@anthropic.com>`.

---

### Task 1: The crop box, the "needs a crop" check and the browser crop

**Files:**
- Create: `src/cropToClothing.js`
- Create: `src/cropToClothing.test.js`
- Modify: `vitest.config.js`, so it also runs `src/**/*.test.js`

**Interfaces:**
- Produces:
  - `clothingBox(image, { minAlpha = 8, margin = 0.03 } = {})` → `{ x, y, width, height } | null`. `image` is `{ width, height, data }` with RGBA bytes.
  - `needsCrop(item)` → boolean.
  - `cropToClothing(dataUrl)` → `Promise<string>`. Browser only.

- [ ] **Step 1: Let Vitest find front-end tests**

`vitest.config.js` becomes:

```js
import { defineConfig } from 'vitest/config'

// Worker tests run in Node with fake Cloudflare bindings, so the app's Vite plugins aren't loaded here.
// Front-end tests cover plain functions only, so they run in Node too.
export default defineConfig({
  test: {
    include: ['worker/**/*.test.ts', 'src/**/*.test.js'],
    environment: 'node',
  },
})
```

- [ ] **Step 2: Write the failing tests**

`src/cropToClothing.test.js`:

```js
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
```

- [ ] **Step 3: Run the tests and watch them fail**

Run: `npx vitest run src/cropToClothing.test.js`
Expected: FAIL. Vitest reports that it can't resolve `./cropToClothing`.

- [ ] **Step 4: Write the module**

`src/cropToClothing.js`:

```js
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
```

- [ ] **Step 5: Run the tests and watch them pass**

Run: `npx vitest run src/cropToClothing.test.js`
Expected: PASS, 7 tests.

Run: `npm test`
Expected: 62 tests pass (55 + 7).

- [ ] **Step 6: Lint and commit**

Run: `npm run lint`
Expected: no output after the `eslint .` line.

```bash
git add vitest.config.js src/cropToClothing.js src/cropToClothing.test.js
git commit -m "Add the crop-to-clothing box, the needs-a-crop check and the canvas crop"
```

---

### Task 2: `updateItem` in the closet store

**Files:**
- Modify: `src/closetStore.js`, adding `updateItem` right after `addItem`
- Create: `src/closetStore.test.js`

**Interfaces:**
- Produces: `updateItem(id, changes)` → `Promise<object | null>`. It returns the updated item, or `null` when no item has that id. The id never changes.

- [ ] **Step 1: Write the failing tests**

`src/closetStore.test.js`:

```js
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addItem, getCloset, updateItem } from './closetStore'

// A stand-in for the phone's storage: idb-keyval backed by a Map.
const store = vi.hoisted(() => new Map())
vi.mock('idb-keyval', () => ({
  get: async (key) => store.get(key),
  update: async (key, change) => {
    store.set(key, change(store.get(key)))
  },
}))

beforeEach(() => store.clear())

describe('updateItem', () => {
  it('changes only the given fields of that one item, and returns it', async () => {
    const shirt = await addItem({ name: 'Shirt', image: 'data:image/webp;base64,big' })
    const jeans = await addItem({ name: 'Jeans', image: 'data:image/webp;base64,wide' })
    const updated = await updateItem(jeans.id, { image: 'data:image/webp;base64,small', cropped: true })
    expect(updated).toEqual({ ...jeans, image: 'data:image/webp;base64,small', cropped: true })
    expect(await getCloset()).toEqual([shirt, updated])
  })

  it('never changes the id', async () => {
    const shirt = await addItem({ name: 'Shirt' })
    expect((await updateItem(shirt.id, { id: 'other', name: 'Tee' })).id).toBe(shirt.id)
  })

  it('returns null and changes nothing for an item that is gone', async () => {
    const shirt = await addItem({ name: 'Shirt' })
    expect(await updateItem('missing', { cropped: true })).toBeNull()
    expect(await getCloset()).toEqual([shirt])
  })
})
```

- [ ] **Step 2: Run the tests and watch them fail**

Run: `npx vitest run src/closetStore.test.js`
Expected: FAIL. `updateItem` is not a function, or the import fails.

- [ ] **Step 3: Add `updateItem`**

Insert this into `src/closetStore.js` directly after the `addItem` function. It uses semicolons, like the rest of the file:

```js
// Change some fields of one item. Returns the updated item, or null if it no longer exists.
// The id never changes.
export async function updateItem(id, changes) {
  let updated = null;
  await update(KEY, (closet = []) =>
    closet.map((item) => {
      if (item.id !== id) return item;
      updated = { ...item, ...changes, id };
      return updated;
    })
  );
  return updated;
}
```

- [ ] **Step 4: Run the tests and watch them pass**

Run: `npx vitest run src/closetStore.test.js`
Expected: PASS, 3 tests.

Run: `npm test`
Expected: 65 tests pass.

- [ ] **Step 5: Lint and commit**

Run: `npm run lint`
Expected: clean.

```bash
git add src/closetStore.js src/closetStore.test.js
git commit -m "Add updateItem to the closet store"
```

---

### Task 3: Crop new uploads in My Closet and saved photos on app open

**Files:**
- Modify: `src/pages/MyCloset.jsx` (CRLF line endings; keep them)
- Modify: `src/App.jsx`

**Interfaces:**
- Consumes:
  - `cropToClothing(dataUrl)` and `needsCrop(item)` from `src/cropToClothing.js` (Task 1);
  - `updateItem(id, changes)` from `src/closetStore.js` (Task 2).

These are browser-only code paths, so there's no unit test. The check is lint, build and a run in a real browser (Step 4).

- [ ] **Step 1: My Closet: crop each new cut-out**

All edits in `src/pages/MyCloset.jsx`:

1. **Import.** Add this after the line `import { removeBackground } from '../api/removeBackground'`:

```js
import { cropToClothing } from '../cropToClothing'
```

2. **Default.** In `emptyItem`, add `cropped: false,` after `backgroundRemoved: false,`:

```js
const emptyItem = {
  name: '',
  category: 'top',
  color: '',
  warmth: 'medium',
  image: '',
  backgroundRemoved: false,
  cropped: false,
}
```

3. **Crop after removal.** In `runBackgroundRemoval`, replace

```js
  setNewItem((previous) => ({ ...previous, image: '', backgroundRemoved: false }))
```

with

```js
  setNewItem((previous) => ({ ...previous, image: '', backgroundRemoved: false, cropped: false }))
```

and replace

```js
    const image = await removeBackground(file)
    if (request !== photoRequest.current) return
    setNewItem((previous) => ({ ...previous, image, backgroundRemoved: true }))
```

with

```js
    const cutOut = await removeBackground(file)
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
```

4. **Kept original.** In `keepOriginalPhoto`, replace

```js
  setNewItem((previous) => ({ ...previous, image: photo.original, backgroundRemoved: false }))
```

with

```js
  setNewItem((previous) => ({ ...previous, image: photo.original, backgroundRemoved: false, cropped: false }))
```

5. **Save.** In the `item` object built in the save handler, add these lines after the `backgroundRemoved: newItem.backgroundRemoved,` line:

```js
    // true once the photo is cropped to the clothing. Older items don't have this field.
    cropped: newItem.cropped,
```

Check the line endings afterwards: `awk '/\r$/{c++} END{print c"/"NR}' src/pages/MyCloset.jsx` must print the same two numbers.

- [ ] **Step 2: App: crop saved photos once, on open**

All edits in `src/App.jsx`:

1. **Imports.** Add `updateItem,` to the `./closetStore` import list, after `updatePlan,`. Then add this after that import:

```js
import { cropToClothing, needsCrop } from './cropToClothing'
```

2. **Start the pass.** In `fetchCloset`, start it right after the closet is shown. Replace

```js
        if (isCancelled()) return
        setCloset(items)
        setLooks(savedLooks)
        setPlans(savedPlans)
```

with

```js
        if (isCancelled()) return
        setCloset(items)
        setLooks(savedLooks)
        setPlans(savedPlans)
        cropOlderPhotos(items, isCancelled, setCloset)
```

3. **The pass.** Add this module-level function directly above `function App() {`.
   - It lives outside the component and gets `setCloset` as an argument.
   - Inside the component, `fetchCloset` would then use another function from the component, and `react-hooks/exhaustive-deps` would warn that the mount effect is missing `fetchCloset`.

```js
// Photos saved before cropping existed still have empty edges around the clothing. Crop each one once,
// one at a time, and show it as it finishes. A photo that can't be cropped is tried again next time.
async function cropOlderPhotos(items, isCancelled, setCloset) {
  for (const item of items.filter(needsCrop)) {
    if (isCancelled()) return
    let image
    try {
      image = await cropToClothing(item.image)
    } catch {
      continue
    }
    if (isCancelled()) return
    // null means she deleted it meanwhile, so there's nothing to show.
    const updated = await updateItem(item.id, { image, cropped: true }).catch(() => null)
    if (updated && !isCancelled()) {
      setCloset((previous) => previous.map((piece) => (piece.id === updated.id ? updated : piece)))
    }
  }
}
```

- [ ] **Step 3: Run every check**

Run these. They don't depend on each other:
- `npm test`: expected 65 pass.
- `npm run lint`: expected clean.
- `npm run typecheck`: expected clean.
- `npm run build`: expected `dist/client` written.

- [ ] **Step 4: Check it in a real browser**

Serve `dist/client` and open it in Chrome. The check needs no back end: it stores the photos straight into storage.

- **Saved photos.** Put two items in IndexedDB, under idb-keyval's default store (`keyval-store` / `keyval`) at key `closet`:
  - a 200×200 PNG data URL with an opaque 100×50 block at (50, 40) and `backgroundRemoved: true`;
  - the same image with `backgroundRemoved: false`.

  Reload and wait about a second. The first item's image is now 106×56 with `cropped: true`. The second is unchanged and has no `cropped`. Reload again: the first item's data URL doesn't change.
- **New uploads.** Import `cropToClothing` in the page and run it on the same data URL: the result is 106×56. Run it on a fully opaque PNG: the same string comes back.

- [ ] **Step 5: Commit**

```bash
git add src/pages/MyCloset.jsx src/App.jsx
git commit -m "Crop new clothing photos after background removal, and saved ones once on open"
```

---

### After the review: fixes

The whole-branch review ("with fixes") found two Important issues and a few Minor ones. These changes were made test-first. The new tests failed on the old code and pass now.

- **`src/cropToClothing.js`:**
  - `cropToClothing` throws unless the encoded result starts with `data:image/`. A failed encode gives `data:,`, which must never replace a saved photo.
  - It also throws when there is no canvas context, or when nothing is visible, since an iPhone out of canvas memory reads back a blank canvas.
  - Both canvases are shrunk to 0×0 in a `finally`.
- **`src/cropToClothing.test.js`:** a `cropToClothing` block with `Image` and `document` stubbed (4 tests). The suite is now 69 tests.
- **`src/pages/MyCloset.jsx`:** a stale request returns before cropping, as well as after.
- **Left as specified:** a saved photo that fails to decode is retried on every open, with no cap. The pass's promise gets no `.catch`, because every await inside it is already guarded.
