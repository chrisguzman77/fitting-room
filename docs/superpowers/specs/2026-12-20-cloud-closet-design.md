# Cloud closet: the closet follows the account

Approved 2026-12-20. Phase 2, piece 3 (after Face ID sign-in). Google sign-in and Gemini auto-fill are on hold.

## Decisions

- **What syncs:** clothes, Lookbook looks and My Week plans, per account.
- **Where:** the data in D1 (`outfit-darling`); the photos in Workers KV (`PHOTOS`, id
  `c373afc0f57040ccbf09129a9c6c1686`, already created). No card: R2 needs one, so it was declined.
- **Phone copy:** the app keeps a copy of the signed-in account's data (photos included) in IndexedDB and shows
  it at once, then refreshes it from the server. **View offline, change online:** offline you can browse;
  any change says "You're offline. Connect to make changes."
- **Existing phone data moves into the account** automatically, once, the first time the new version opens
  signed in. It can be interrupted and resumed without duplicates. Afterwards the old local data is removed.
- **Sign out** (or a session that ended) clears the phone copy. **Delete my account** deletes the account's
  clothes, looks, plans and photos too.

## Free-plan limits that shape the design

KV: 1 GB, 1,000 writes and 1,000 deletes a day, values up to 25 MiB. D1: 500 MB, 2 MB per row. Workers Free:
**50 subrequests per request (KV and D1 calls count)** and 10 ms CPU. iPhone Safari can't encode WebP, so cropped
photos are PNGs of roughly 0.5–1 MB; they go in KV as they are.

## Data

`migrations/0002_closet.sql`:

```sql
-- One account's clothes, looks and plans. Ids are made on the phone (unique per account), so the same
-- piece keeps its id from the phone's old storage into the account. Times are milliseconds since 1970.
CREATE TABLE items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,         -- JSON from cleanItem()
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE TABLE looks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,         -- JSON from cleanLook()
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE TABLE plans (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,         -- JSON from cleanPlan()
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
-- Photos still to delete from KV (a request can only make 50 KV/D1 calls). The cron empties it.
CREATE TABLE photo_trash (
  key TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL
);
```

- Photo KV key: `photo/{userId}/{itemId}`, metadata `{ type }` (`image/png` | `image/webp` | `image/jpeg`).
- Ids: strings matching `^[A-Za-z0-9_.:-]{1,100}$` (no `/`). Lists come back in `created_at` order.

### Validation (`worker/closetData.ts`)

Text is cleaned with darling.ts's `clip()` (invisible characters stripped, trimmed, cut to the max), never
rejected for length, so old phone data always moves. Unknown fields are dropped. Wrong types or values → 400.

- **Item:** `id`; `name` (≤ 80, may be empty); `category` ∈ top | bottom | dress | shoes | accessory (required);
  `color` (≤ 40); `warmth` ∈ light | medium | warm | null; `tags` (≤ 10 strings of ≤ 30); `backgroundRemoved`
  and `cropped` (booleans, kept only if present).
- **Outfit** (inside looks and plans): normalized like `src/outfit.js`'s `normalizeOutfit`: `type` ∈ separates |
  dress; slot ids valid ids or null; `accessories` ≤ 10 ids.
- **Look:** `id`; `itemIds` (outfit); `aesthetic` (≤ 80); `weather` (≤ 40); `name` (≤ 40, optional); `darling`
  `{ request ≤ 600, explanation ≤ 3000 }` (optional); `savedAt` (ISO string ≤ 40, else now).
- **Plan:** `id`; `date` (a real `YYYY-MM-DD`, required); `occasion` (≤ 80); `notes` (≤ 300); `outfit`;
  `lookId` (optional id); `createdAt`, `updatedAt` (ISO, optional).
- **Caps per account:** 1,000 items, 1,000 looks, 2,000 plans → 403 "Your closet is full. Remove something to
  add more." Photo ≤ 3 MB → else 413. Photo type is detected from its first bytes (PNG, WebP, JPEG), never from
  the client; anything else → 400.

## API (`worker/closet.ts`, mounted at `/api`; all need a signed-in user)

| Route | Body | Answer |
|---|---|---|
| `GET /api/closet` | – | `{ items, looks, plans }` (items without photos) |
| `GET /api/items/:id/photo` | – | the photo bytes, `Content-Type` from KV metadata; 404 if none |
| `POST /api/items` | multipart: `item` (JSON text), `photo` (file) | 201 `{ item }`; 200 `{ item }` if the id exists already (photo untouched) |
| `DELETE /api/items/:id` | – | `{ ok: true }` (also when it was already gone) |
| `POST /api/looks` | JSON look | 201 `{ look }`; 200 if the id exists |
| `DELETE /api/looks/:id` | – | `{ ok: true }` |
| `POST /api/plans` | JSON plan | 201 `{ plan }`; 200 if the id exists |
| `PATCH /api/plans/:id` | JSON `{ date?, occasion?, notes?, outfit? }` | 200 `{ plan }` (with `updatedAt` now); 404 if missing |
| `DELETE /api/plans/:id` | – | `{ ok: true }` |

- `POST /api/items` writes the photo to KV first, then the row; if the row fails, it deletes the photo again.
- `DELETE /api/items/:id` deletes the row, then the photo; if the KV delete fails, the key goes to `photo_trash`.
- Writes (POST, PATCH, DELETE above) use a new rate limiter `WRITE_LIMITER` (60 per 60 s per account, its own
  binding with `namespace_id` "1002"), answering 429 like `rateLimit`.
- Body limit: 4 MB for `POST /api/items`; everything else keeps 1 MB (remove-background keeps 15 MB).
- `Cache-Control: no-store` stays on every /api answer, photos included (the phone keeps its own copy).
- **CSRF:** Hono's `csrf()` on `/api/*` (checks Origin / Sec-Fetch-Site on form-like and body-less writes), and
  `onError` returns an `HTTPException`'s own response instead of a 500. Tests send a matching `Origin`.
- **Delete my account:** in the same D1 batch, before deleting the user, copy the account's photo keys into
  `photo_trash` (`INSERT … SELECT 'photo/' || user_id || '/' || id FROM items WHERE user_id = ?`). The cascade
  removes items, looks and plans. Then delete up to 40 trashed photos right away.
- **Cleanup cron** (`triggers.crons: ["*/30 * * * *"]`): each run deletes up to 40 keys from KV and then from
  `photo_trash`. `worker/index.ts` exports `{ fetch: app.fetch, scheduled }`; `app` stays importable for tests.

## App

### Units

- `src/api/config.js`: `apiFetch` turns a network failure (fetch throws `TypeError`) into an `OfflineError`
  (`offline: true`, message "You're offline. Connect to make changes.") and calls an `onOffline` handler;
  any answer from the server calls an `onOnline` handler. App.jsx sets both, like `onSignedOut`.
- `src/api/closet.js` (new): one function per route above, throwing `Error(data.error)` on error answers.
  `fetchPhoto(id)` returns a data URL. `createItem(item, photoBlob)` sends multipart.
- `src/photoUpload.js` (new): `preparePhoto(dataUrl, { transparent })` → a Blob the server accepts
  (PNG / WebP / JPEG, ≤ 3 MB). Kept originals (`backgroundRemoved === false`) are always shrunk to at most
  1000 px as JPEG 0.85; a cut-out that is too big or another type is redrawn as PNG at most 1000 px (then 700 px
  if still over 3 MB).
- `src/closetStore.js`: the **phone copy**, per account: IndexedDB keys `closet:{userId}`, `looks:{userId}`,
  `plans:{userId}` and `lastUser`. The exported write functions keep their names and shapes (`addItem`,
  `removeItem`, `saveLook`, `removeLook`, `addPlan`, `updatePlan`, `removePlan`) but now call the server first
  and then update the phone copy, so MyCloset.jsx and App.jsx callers keep working. `setOwner(userId)` picks
  whose copy is used. `clearCopy(userId)` deletes it. `updateItem` and the old un-namespaced reads go away.
- `src/syncCloset.js` (new): `syncCloset(userId)` gets `/api/closet`, keeps the photos the phone already has,
  downloads missing ones (4 at a time; a failed download leaves `image: ''` and is retried next sync), writes the
  copy and returns `{ items, looks, plans }`.
- `src/moveLocalCloset.js` (new): `hasLocalCloset()` and `moveLocalCloset({ onProgress })`. Reads the old keys
  `closet`, `looks`, `plans`; ids become strings; photos needing it are cropped (`cropToClothing`, keep the photo
  on failure) and prepared; then items, looks and plans are sent with their own ids (a 200 "already there" counts
  as done, a 429 waits 10 s and retries). Only after everything succeeded are the old keys deleted. Any other
  failure stops and is retried the next time the app opens.

### App.jsx flow

- **signed-in:** `setOwner(user.id)`, show the phone copy at once (if any). If `hasLocalCloset()`: a blocking
  "Moving your closet to your account… 12 of 40" card in place of the pages, then sync. Otherwise sync in the
  background and swap in the fresh data. If moving fails: "Couldn't finish moving your closet." with Try again.
- **offline** (getMe couldn't reach the server): open `lastUser`'s copy.
- **signed-out** (incl. a 401 later, sign out, account deleted): `clearCopy` for that user, empty state,
  welcome window.
- An **offline banner** under the header ("You're offline. You can look around; changes need a connection.")
  shows while the last request failed for lack of a connection, and hides on the next server answer or the
  browser's `online` event.
- `cropOlderPhotos` leaves App.jsx: old photos are cropped while moving, and new pieces are cropped when added.
- Page code doesn't change: pages keep their own "Could not … Please try again." messages, and the banner
  explains why.

## Testing

- Worker (Node, fake KV in `test-helpers.ts`): validation of each kind (clip, enums, ids, outfits, dates);
  caps (403); photo type sniffing and 3 MB (400/413); idempotent creates (200, photo untouched); the KV-then-row
  rollback; per-account isolation (user B can't see or delete A's things or photo); PATCH 404; write limiter 429;
  csrf (form post with a wrong Origin → 403, matching Origin passes); account deletion trashes photos and deletes
  up to 40; cron drains the trash 40 at a time; `GET /api/closet` order.
- Front end (Node unit tests with a Map-backed idb-keyval and mocked fetch): `apiFetch` offline handling;
  `syncCloset` keeps cached photos and downloads only missing ones; `moveLocalCloset` happy path, resume after a
  failure without duplicates, 429 retry, old keys removed only at the end; closetStore writes call the server
  before the copy and don't touch the copy when the server fails.
- Headless Chrome e2e (virtual Face ID): a phone with an old local closet signs in → it moves → reload shows it
  from the account → a second fresh profile signing in to the same account sees it → remove a piece → offline
  (DevTools network off) browsing works and adding shows the banner → sign out clears the copy.

## Release

`npm run deploy` applies migration 0002 before the new Worker serves traffic (answer yes). wrangler.jsonc gains
the `PHOTOS` KV binding, the `WRITE_LIMITER` rate limiter and the cron trigger.
