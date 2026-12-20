# Crop photos to the clothing: design

Date: 2026-12-20
Status: approved

## Problem

Background removal makes the photo's background transparent, but keeps the photo's full size. Style Me!, My Closet, Lookbook and My Week fit the whole picture into each box, empty edges included, so the clothing can look small.

For example, a real quarter-zip photo was 750×1000 pixels, and the clothing filled only 513×743 of it. Cropping that photo alone makes the clothing about 35% bigger in a Style Me! box.

## Goal

The borders of every background-removed photo close in on the clothing:

- new photos as soon as their background is removed;
- photos already in the closet, once, the next time the app opens.

Nothing else on screen changes.

## How the crop works

- **The box** covers every pixel whose alpha is 8 or more. Fainter pixels are ignored, so a faint haze left by background removal can't hold the borders open.
- **The margin** is 3% of the box's longer side on each side, kept inside the photo, so the clothing doesn't touch the frame's edge.
- **If the box already fills the whole photo**, the photo is returned unchanged and is not re-encoded.
- **If nothing is visible, the crop fails.**
  - A cut-out always shows something. An iPhone out of canvas memory reads back a blank canvas, so "nothing visible" means the photo couldn't be read.
  - The photo is kept and tried again, never marked as done.
- **Otherwise** the box is drawn onto a canvas of its size and encoded as `image/webp` at quality 0.9. Browsers that can't make WebP, such as Safari on iPhone, return PNG, and that is kept.
- **A failed encode** gives `data:,` instead of an error. It counts as a failure, so it can never replace a saved photo. A missing canvas context is a failure too.
- **Both canvases are shrunk to 0×0 afterwards**, even after a failure. Safari on iPhone caps the memory all canvases share, and the open-time pass crops many photos in a row.

## New photos (My Closet, Add Clothing)

- After `removeBackground(file)` succeeds, a stale request (she picked another photo meanwhile) stops before cropping. Otherwise the cut-out is cropped before the preview shows it. The status stays "processing" until the crop finishes.
- **If the crop throws**, the uncropped cut-out is used, with no message. The item is saved without the `cropped` mark, so the next app open crops it.
- On Save, the item stores `cropped: true` when the crop succeeded.
- **"Keep the original photo"** is not cropped. Its item has `backgroundRemoved: false`.

## Clothes already in the closet

- After the closet loads, the app goes through the items one at a time. It crops each item that needs it and saves `{ image, cropped: true }`, then shows the updated item.
- **An item needs a crop when all of these are true:**
  - it has no `cropped: true`;
  - its `backgroundRemoved` is not `false` (older items have no such field, and are checked anyway);
  - its image is a `data:image/` URL.
- **A photo with no empty edges** comes back unchanged and is just marked `cropped: true`.
- **If a crop throws**, that item is left as it is and tried again the next time the app opens.
- **If she deletes the item mid-crop**, nothing is saved: `updateItem` returns `null` for an id that's gone, and the screen is not updated.
- **If the page goes away**, the pass stops before its next save, using the same `isCancelled` check the closet load uses.
- Saved looks and plans refer to items by id, so they show the cropped photo with no extra work.

## Pieces

| File | Change |
|---|---|
| `src/cropToClothing.js` (create) | Pure `clothingBox(image, { minAlpha, margin })` → `{ x, y, width, height }` or `null`. Pure `needsCrop(item)`. Browser-only `cropToClothing(dataUrl)` → `Promise<dataUrl>`. |
| `src/cropToClothing.test.js` (create) | Node tests for `clothingBox` and `needsCrop` on made-up pixel grids. |
| `src/closetStore.js` (modify) | `updateItem(id, changes)`: changes one item and returns it, or returns `null` if the id is gone. It never changes the id. |
| `src/closetStore.test.js` (create) | Tests `updateItem`, with idb-keyval faked by an in-memory Map. |
| `src/pages/MyCloset.jsx` (modify) | Crop after background removal; save `cropped`. |
| `src/App.jsx` (modify) | After the closet loads, crop older photos one at a time. |
| `vitest.config.js` (modify) | Also run `src/**/*.test.js`. |

## Testing

- `clothingBox`:
  - an opaque block in a transparent image gives the block plus a 3% margin;
  - pixels below alpha 8 are ignored;
  - the margin is clamped at the photo's edges;
  - a fully transparent image gives `null`;
  - a fully opaque image gives the whole photo.
- `cropToClothing`, with a stand-in browser (`Image` and `document` stubbed):
  - it crops to the box and frees both canvases;
  - it returns the same photo when the clothing fills it;
  - it throws on a `data:,` encode, on a missing context, and when nothing is visible.
- `needsCrop`: true for a background-removed or older data-URL item. False when the item is already cropped, was kept as the original, or has no data URL.
- `updateItem`: changes only that item's given fields, keeps its id, and returns `null` for a missing id.
- `npm test`, `npm run lint`, `npm run typecheck` and `npm run build` pass, and the existing 55 tests keep passing.
- **By hand:** add a photo and see the preview, Style Me! and My Closet show it cropped. Then reload with older uncropped items in the closet, and see them crop once and stay cropped.
