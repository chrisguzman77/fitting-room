# Closet subcategories and Edit — design

Status: approved by the user on 2026-12-21. Branch `closet-subcategories-edit`, off `dev` at 7843375.
The mockup the user picked from (option A) is `.superpowers/brainstorm/25943-1797877116/content/subcategories-edit.html`.

## Goal

1. The person can make their own **subcategories** under each fixed category (Tops, Bottoms, Dresses, Shoes),
   named however they like: by type, color or occasion. A piece can be in **several** subcategories of its category.
2. Each closet piece gets an **Edit** button next to Delete. Everything set when adding a piece can be changed
   after it is saved: photo, name, category, fabric weight, color, and now its subcategories.

The four categories stay fixed. Subcategories are used in My Closet (filtering, search, card pills) and by Ask Darling,
which sees their names. Style Me's own pickers do not filter by them (out of scope).

## What the person sees

### My Closet filter (option A)

- The category chips stay as they are: All · Tops · Bottoms · Dresses · Shoes.
- When a category other than All is picked, a second chip row appears under it:
  `TOPS ›` label, then `All tops`, then one chip per subcategory of that category (in the order they were made),
  then `＋` (aria-label "Add a Tops subcategory") and `✎ Edit list`.
- Picking a subcategory chip shows only the pieces of that category that are in it. `All tops` shows every top.
- Picking another category, or All, resets the subcategory choice to "All …". If the chosen subcategory is deleted,
  the row falls back to "All …".
- `＋` and `✎ Edit list` both open the subcategories pop-up for that category; `＋` puts the cursor in its new-name box.
- Search also matches a piece's subcategory names.

### Cards

- Under the "TOP · black" line, the piece's subcategories show as pills (the existing `.clothing-tags` row), followed
  by any old tags the piece still has.
- The bottom of the card has two image buttons side by side: **Edit** then **Delete**. Both keep a 44 px tall tap target;
  each image is about 72 px wide so both fit on a phone card. Edit's aria-label is "Edit {name}".
- Edit art: `src/assets/buttons/edit-button.png`, the same size (128×63) and look as `remove-button.png` (grey bevel,
  same pixel font, same text color), reading "Edit".

### Add and Edit pop-up

The existing Add pop-up does both jobs.

- Add: title "♡ Add to My Closet", button "♡ Save to Closet" (as today).
- Edit: title "♡ Edit this piece", button "♡ Save changes", every field filled in from the piece, the photo showing
  the current one. Choosing a new photo works exactly as in Add (background removal runs again, with the same
  Try again / Keep original choices). Not choosing one keeps the current photo.
- New field in both, between Fabric weight and Color: **SUBCATEGORIES**. It shows a toggle chip for each subcategory of
  the selected category (`✓ Work` when on), plus a dashed `＋ New` chip. `＋ New` turns into a small name box with Add;
  Add makes the subcategory right away and turns it on for this piece. With no subcategories yet, only `＋ New` shows.
- Changing the category turns off all subcategories (they belong to the old category) and shows the new category's chips.
- The field is hidden for an `accessory` piece (old data; accessories have no subcategories). For such a piece the
  category select also lists "Accessories" so the piece can stay one.
- Edit needs a name, as Add does; it doesn't need a new photo. A piece whose photo hasn't downloaded yet can still be
  edited; its photo is kept.
- Saving an edit keeps the piece where it is in Lookbook looks and My Week plans, even after a category change.

### Subcategories pop-up (`✎ Edit list` / `＋`)

A RetroModal titled "♡ Tops subcategories" (the category's plural label).

- One row per subcategory: its name, "N pieces" ("1 piece"), **Rename** and **Delete**.
- Rename turns the row into a name box with Save and Cancel.
- Delete turns the row into: `Delete "Work"? Its pieces stay in your closet.` with Delete and Keep.
- Under the list: a name box ("New subcategory name", max 30 characters) and **Add**.
- Under that, the note: "Deleting a subcategory only takes pieces out of it. They stay in your closet."
- With none yet: "No subcategories yet. Add one to sort your tops." (category word in lowercase plural).
- At 20 in this category the name box and Add are disabled with "You can have up to 20 subcategories in each category."
- Errors show in the pop-up (`role="alert"`), and the pop-up stays open.

### Offline

As for every other change: viewing works offline, changes need a connection. An offline Save, Add, Rename or Delete
shows "You're offline. Connect to make changes." (the `OfflineError` message) and changes nothing.

### Ask Darling

Each piece sent to Darling also carries the names of its subcategories, so a request like "something from my Work tops"
can be met. Nothing changes on screen.

## Data

- **Subcategory**: `{ id, category, name }`. `category` is one of `top`, `bottom`, `dress`, `shoes`. `name` is 1–30
  characters after trimming (whitespace runs collapse, as `clip()` does), unique within its category ignoring case.
  Ids are made on the phone with `makeId('subcat')`, like other records.
- **Item** gains:
  - `subcategories: string[]` — ids of subcategories of the item's own category, at most 10, no repeats.
    Missing on old items, which means none.
  - `photoVersion?: number` — set by the server (milliseconds) each time an edit replaces the photo. Missing means the
    photo is the one the piece was added with. Phones use it to know a cached photo is out of date.
- Limits: 20 subcategories per category (so at most 80 per account).

## Server (worker)

### Migration `migrations/0003_subcategories.sql`

```sql
-- One account's subcategories ({ id, category, name } from cleanSubcategory()).
CREATE TABLE subcategories (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
```

Deleting the account removes them through the foreign key, like items, looks and plans.

### `worker/closetData.ts`

- `SUBCATEGORY_CATEGORIES = ['top', 'bottom', 'dress', 'shoes']`, `MAX_SUBCATEGORIES = 10` (per item),
  `MAX_SUBCATEGORY_NAME = 30`.
- `cleanSubcategory(raw)`: `{ id, category, name }` or null when the id isn't valid, the category isn't one of the
  four, or the clipped name is empty. The name is `clip(raw.name, 30)`.
- `cleanItem(raw)` also keeps `subcategories` (valid ids only, deduplicated, first 10; anything else means `[]`) and
  `photoVersion` when it is a positive safe integer. Old items without `subcategories` get `[]`.

### Routes in `worker/closet.ts`

All limited to the session's user. Writes go through `writeLimit`: add `/api/subcategories/*` to its route list in `worker/index.ts` (Hono's `/x/*`
also matches `/x`, so listing `/api/subcategories` as well would run the limiter twice).

- **GET `/api/closet`** returns a fourth list, `subcategories`, in the same batch call and the same joined-JSON style:
  `{"items":[…],"looks":[…],"plans":[…],"subcategories":[…]}`.
- **POST `/api/items`** (existing): after `cleanItem`, a non-empty `subcategories` list is filtered to ids that exist
  for this user in the item's category (one D1 query, skipped when the list is empty). The moved-in closet never has
  any, so the move is unaffected.
- **PATCH `/api/items/:id`** (new), multipart like POST:
  - `item`: JSON of the changes. Only `name`, `category`, `color`, `warmth` and `subcategories` are taken; with a photo
    also `backgroundRemoved` and `cropped`. Anything else (id, tags, photoVersion) is ignored.
  - `photo` (optional): checked exactly as in POST (3 MB → 413 "That photo is too large (up to 3 MB).", wrong type → 400
    "Please send a PNG, WebP or JPEG photo.").
  - Steps: read the row (404 `Not found.` if missing) → merge `{ ...saved, ...changes }` → `cleanItem` (null → 400
    "Please send a valid piece of clothing.") → filter `subcategories` to the user's ids in the item's (new) category
    → if a photo came: put it in KV at the same key (KV failure → 503 "Couldn't save the photo right now. Please try
    again later." with `retryable: true`, nothing changed) and set `photoVersion = Date.now()` → UPDATE the row →
    `{ item }` with 200.
  - At most 4 D1/KV calls.
  - Body limit: PATCH `/api/items/:id` uses the same `itemBody` limit as POST `/api/items` (today it would get the
    small JSON limit and refuse photos).
- **POST `/api/subcategories`**, JSON `{ id, category, name }`:
  - `cleanSubcategory` null → 400 "Please send a valid subcategory."
  - One query reads the rows with this id or in this category. A row with this id → 200 `{ subcategory: saved }`
    (a create sent again). 20 already in the category → 403 "You can have up to 20 subcategories in each category."
    Same name in the category, ignoring case (compare `name.toLowerCase()` in JS, so non-ASCII letters work) → 409
    "You already have a subcategory with that name."
  - Insert with `ON CONFLICT DO NOTHING` → 201 `{ subcategory }` (200 if another request saved it first).
- **PATCH `/api/subcategories/:id`**, JSON `{ name }` (the category never changes):
  - One query reads every row in the target's category (the target included). Target missing → 404 `Not found.`
  - Clipped name empty → 400 "Please give the subcategory a name." Taken by another row in the category (ignoring case)
    → 409 "You already have a subcategory with that name." Otherwise UPDATE → 200 `{ subcategory }`.
    Renaming to the same name with different case is allowed.
- **DELETE `/api/subcategories/:id`**: one `DB.batch` of two statements: delete the row, and remove the id from every
  one of the user's items that has it (`json_set` + `json_each` + `json_group_array`, wrapped in `json()` so it stays
  an array, only on rows whose list contains the id). → 200 `{ ok: true }`. An invalid id → 200 `{ ok: true }`.

### Ask Darling (`worker/darling.ts`)

- `StylistItem` gains `subcategories: string[]` (names). `cleanCloset` keeps `stringList(item.subcategories, 10, 30)`.
- The prompt adds one line to its wardrobe rules: each item's `subcategories` are the owner's own labels for it
  (like "Work" or "Going out"); use them when the request mentions them. Slot matching still uses `category` only.

## App

### `src/api/closet.js`

- `fetchCloset()` now also gives `subcategories`.
- `patchItem(id, changes, photo)` → PATCH multipart (`item` JSON without `image`; `photo` only when given) → the item.
- `createSubcategory(subcategory)`, `patchSubcategory(id, changes)`, `deleteSubcategory(id)`, same style as looks and plans.

### `src/subcategories.js` (new, with tests)

Shared rules so My Closet, the store and Darling agree:
- `SUBCATEGORY_LIMIT = 20`, `SUBCATEGORY_NAME_MAX = 30`.
- `subcategoriesOf(list, category)` — that category's subcategories, in list order.
- `itemSubcategories(item, list)` — the item's subcategories that still exist and are in its category, in list order
  (stale or foreign ids are ignored).
- `nameTaken(list, category, name, exceptId)` — same rule as the server (trimmed, whitespace collapsed, lowercased).

### `src/closetStore.js`

- The copy has a fourth key, `subcategories:{userId}`. `readCopy`, `writeCopy` and `clearCopy` handle all four;
  `readCopy` gives `subcategories: []` when the key is missing.
- `updateItem(id, changes, image)`:
  - `image` given (a new photo): `preparePhoto(image, { transparent: changes.backgroundRemoved !== false })`, send it,
    and the copy gets the uploaded photo as a data URL (as `addItem` does).
  - No image: the copy keeps the piece's current photo.
  - Returns the saved item (with `image` only when it changed), or `null` when the server says 404. On 404 the piece
    is removed from the copy.
- `addSubcategory(subcategory)` (keeps a given id, else `makeId('subcat')`), `renameSubcategory(id, name)`,
  `removeSubcategory(id)`. Removing also takes the id out of every piece in the copy.
- Every one goes to the server first and changes the copy only after it worked, through `changeCopy` (so `writeCount`
  goes up), like the existing functions.

### `src/syncCloset.js`

- The closet it returns and writes has `subcategories` too, and the fingerprint includes them.
- A cached photo is reused only when the cached piece's `photoVersion` equals the fresh piece's (both missing counts as
  equal). Otherwise the photo downloads again.

### `src/openCloset.js`, `src/App.jsx`

- `noCloset` gains `subcategories: []`. The closet shown includes `subcategories` (missing → `[]`, e.g. the phone's old
  closet offline).
- App keeps `subcategories` state next to `looks` and `plans`, resets it the same way, and passes it (and its setter)
  to My Closet, and the list to Style Me for Darling.

### `src/api/stylist.js`, `src/pages/StyleMe.jsx`

`askDarling({ closet, subcategories, ... })`; `lightCloset` adds `subcategories: itemSubcategories(item, list).map(name)`.

### `src/pages/MyCloset.jsx` (+ `MyCloset.css`)

As in "What the person sees". Notes:
- One pop-up with an `editingId` (null = Add). The save builds the same item shape for both; Edit calls `updateItem` and
  replaces the piece in the list (`{ ...old, ...saved }`), Add calls `addItem` as today (now with `subcategories`).
- `pendingId` refs keep one id per new subcategory while it is being created, as for items.
- Error text: a server answer or offline error shows its own message; anything else shows "Could not save your changes.
  Please try again." (Edit) / the existing Add message.
- An Edit that gets `null` back closes the pop-up, removes the piece from the list and shows "That piece was already
  removed." in the closet's error line.
- `MyCloset.jsx` uses CRLF line endings; keep them.

### `src/test-server.js`

The fake API used by app tests gains the same routes and rules: subcategories in `/api/closet`, POST/PATCH/DELETE
`/api/subcategories`, PATCH `/api/items/:id` with `photoVersion`, the item subcategory filter.

## Free plan check

- Item PATCH: ≤ 4 D1/KV calls. Subcategory routes: 2 D1 calls each (one read + one write, or one batch).
- KV writes only grow when a photo is changed (one write each), well inside 1,000 a day.
- D1 rows: at most 80 subcategory rows per account; an item row grows by at most 10 ids.

## Testing

- Worker (`worker/closetData.test.ts`, `worker/closet.test.ts`, `worker/darling.test.ts`, `worker/index.test.ts`):
  `cleanSubcategory`/`cleanItem` rules; every route's success and error answers above; per-category limit and
  case-insensitive duplicate (including a non-ASCII name like "Été" vs "été"); create sent twice; delete removes the id
  from items (and leaves other ids and other users alone); PATCH item with and without a photo, `photoVersion` set only
  with a photo, KV failure leaves the row unchanged, category change filters subcategories; POST item subcategory
  filter; GET `/api/closet` has four lists; another user's subcategories can't be read, renamed, deleted or assigned;
  writeLimit and body limit apply to the new routes; Darling keeps subcategory names and the prompt mentions them.
- App: `src/subcategories.test.js`; `closetStore.test.js` (4th key, `updateItem` with/without photo and on 404, the
  three subcategory functions, delete strips ids from the copy); `syncCloset.test.js` (`photoVersion` re-download,
  subcategories in the copy); `openCloset.test.js` (subcategories shown); a stylist test that names reach Darling.
- E2E (extends the scratchpad `closet-e2e/e2e.mjs`, run against `vite preview` with local D1 after `0003` is applied):
  make a Tops subcategory from `＋`, add a top into it from the Add pop-up, filter by it, rename it (pill changes),
  edit a piece's name/color/subcategories and then its photo (card shows the new photo, still after a reload),
  delete the subcategory (pill gone, piece stays), offline Edit shows the offline message. No CSP violations.
  Another device picking up a changed photo is covered by the `syncCloset` unit test.

## Build tracks

Two worktrees off the spec commit, builders leave changes uncommitted, the lead reviews and commits:

1. **server**: migration 0003, `closetData.ts`, `closet.ts` routes, `index.ts` limits, `darling.ts`, worker tests.
2. **app**: `src/api/closet.js`, `src/subcategories.js`, `closetStore.js`, `syncCloset.js`, `openCloset.js`, `App.jsx`,
   `stylist.js`, `StyleMe.jsx`, `MyCloset.jsx`/`.css`, `test-server.js`, the Edit button art, app tests.

The tracks share only the API shapes in this spec. After both pass review: merge, `wrangler d1 migrations apply
outfit-darling --local`, full checks, e2e, final review, merge into `dev`. Deploying needs the remote migration 0003
(the user answers "yes" during `npm run deploy`).

## Out of scope

Style Me filtering by subcategory; reordering subcategories; moving a subcategory to another category; bulk-assigning
pieces from the subcategories pop-up; Gemini auto-fill.

## Added during the build (reviews)

- **Server:** a PATCH `/api/items/:id` whose piece is deleted while it runs answers 404 and deletes the photo it just
  saved (or trashes it). A new photo drops the old photo's `backgroundRemoved`/`cropped`, so only the flags sent with
  it count. POST `/api/items` ignores a client-sent `photoVersion`. A `photo` field sent as text is refused (400) on
  PATCH as on POST.
- **App:**
  - The pop-up can't be closed while a save runs, and each opening has its own token, so a save that finishes late
    never touches a newer pop-up (`src/savePiece.js`).
  - Save waits while `＋ New` is adding.
  - At 10 subcategories on a piece, the others are disabled with "A piece can be in up to 10 subcategories.";
    `＋ New` still creates one but doesn't turn it on.
  - Renaming or deleting a subcategory that is already gone removes it and shows
    "That subcategory was already deleted."
  - The filter row's `＋` and `✎ Edit list` are 44 px tall on phones. Focus goes to the Edit pop-up on open and back
    to a sensible control after list changes.
  - The phone copy keeps `imageVersion` (copy only, never sent): the `photoVersion` of the image it actually holds.
    The sync reuses a cached image only when `imageVersion` equals the fresh `photoVersion`, so a copy can't pair an
    old photo with a newer version.
- **Strings the spec didn't list:** "Please add a name." (Edit without a name), "Could not save your changes. Please try
  again." (other failed subcategory changes), "Adding…", and the × label "Close edit window".
- On a 375 px phone the Edit and Delete art shows about 56 px wide (the transparent margins are cropped); tap targets
  stay 44 px tall.
