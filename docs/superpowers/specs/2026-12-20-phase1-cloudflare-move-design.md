# Phase 1: Move Outfit Darling to Cloudflare

- **Date:** 2026-12-20
- **Status:** Design approved; spec awaiting review
- **Repo:** github.com/chrisguzman77/fitting-room (a fork, worked on solo)

## Why

- remove.bg closed its self-serve API on 2026-12-01, so background removal fails for every upload today.
- The app runs as two Railway services that belong to the original team. This fork needs its own free hosting.
- This is phase 1 of 3. Phase 2 adds accounts and cloud storage (D1, R2). Phase 3 adds photo upgrades (trimmed edges, Gemini auto-fill, photo tips).

## Goals

1. The whole app runs as one Cloudflare Worker at `outfit-darling.<account>.workers.dev`, on the Workers Free plan.
2. Background removal works again, using Cloudflare Images (`segment: "foreground"`).
3. Style Me!, Ask Darling and the forecast work as they do today.
4. Normal iPhone photos up to 20 MB are accepted.
5. Pushing to `main` on the fork deploys automatically.

## Non-goals

- Accounts, sign-in, D1 and R2 (phase 2). The closet, looks and plans stay in the browser's IndexedDB.
- Trimming cut-out edges, Gemini auto-fill and photo tips (phase 3).
- Deleting the unused `CameraUpload.jsx`, or renaming "The Fitting Room" in the PWA manifest.
- A custom domain.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Hosting | One Worker serves the React build as static assets and the API under `/api/*` | Same origin: no CORS now, and first-party login cookies in phase 2 |
| Project layout | One npm project at the repo root, using `@cloudflare/vite-plugin` | One dev command, one build, one deploy |
| Server framework | Hono, in TypeScript | Express doesn't run on Workers; Hono's routing is close to Express |
| Background removal | Cloudflare Images binding, `segment: "foreground"`, WebP output | remove.bg is gone; 5,000 a month free; full resolution |
| Gemini | Plain `fetch` to the REST `generateContent` endpoint, no SDK | The app makes one call; `@google/genai` is known to crash Cloudflare's Vitest pool |
| Abuse protection | Per-IP rate limit on the two costly endpoints; a free-tier Gemini key | No logins until phase 2; free plans fail instead of billing |
| Tests | Vitest in Node, calling the Hono app with fake bindings | The server only uses `fetch` and bindings, which are easy to fake; avoids the Workers pool's known instability |
| React app language | Stays JavaScript | A rewrite adds no features |

## Layout

Before:

```
client/   React + Vite app (own package.json)
server/   Express API (own package.json)
```

After:

```
package.json, wrangler.jsonc, tsconfig.json, vite.config.js, vitest.config.js, eslint.config.js, index.html
.dev.vars.example, .node-version
public/                   moved from client/public
src/                      moved from client/src (only the edits listed below)
worker/
  index.ts                Hono app: routes, body limit, rate limiting, JSON errors
  outfitPicker.ts         port of server/outfitPicker.js
  darling.ts              port of server/darling.js: prompt, schema, validation
  gemini.ts               one function: call Gemini, return the parsed JSON answer
  backgroundRemoval.ts    data URL in, Images binding, WebP data URL out
  weather.ts              Open-Meteo request and the hot/mild/cold label
  test-helpers.ts         fake bindings and request helpers for tests
  *.test.ts               tests next to the code they cover
```

Removed: `server/` (including the unused `sampleCloset.js`), `client/README.md`, `client/.env.example`, and `client/.gitignore` (its entries merge into the root `.gitignore`).

## Request routing

`wrangler.jsonc` assets use `not_found_handling: "single-page-application"` and `run_worker_first: ["/api/*"]`. Every `/api/*` request reaches Hono; everything else is served from the Vite build, with `index.html` as the fallback. An unknown `/api/*` path returns a JSON 404.

## API

All JSON. Request and response shapes stay the same except where marked. Existing error messages are kept wherever the case still exists. The one exception is the missing-key message, which now points to `.dev.vars` and Worker secrets instead of `server/.env`.

| Route | Request | Success | Errors |
|---|---|---|---|
| `GET /api/health` | none | `{ status: "ok", message }` | none |
| `POST /api/outfit` | `{ closet, aesthetic?, weather?, mode? }` | `{ type, top, bottom, dress, shoes }`, each an item or `null` | 400 empty closet |
| `POST /api/recommend-outfit` | `{ closet, request?, occasion?, aesthetic?, weather?, forecast?, today?, avoid? }` | Same shape as today (output of `validateRecommendation`) | 400 no closet, no valid items or no request; 429 rate limited; 503 no `GEMINI_API_KEY`; 502 unreadable answer; 500 Gemini error |
| `POST /api/remove-background` | `{ image: <data URL> }` | `{ image: "data:image/webp;base64,…" }` **(was PNG)** | 400 not an image data URL; 413 body over 15 MB; 429 rate limited; 503 monthly limit reached; 502 other failure. Each carries `retryable` as today |
| `GET /api/weather?lat&lon&date?` | query | `{ date, high, low, rainChance, weather }` | 400 missing `lat`/`lon`; 502 Open-Meteo error; 500 |

`GET /api/options` is not ported: nothing in the app calls it.

All `POST` routes keep the old 15 MB body limit (`hono/body-limit`), returning 413.

## Background removal

1. Check that the body is `data:image/…;base64,…`.
2. Pass the base64 text straight to the binding: `env.IMAGES.input(stream, { encoding: "base64" })`. The binding decodes it, so the Worker never loops over the bytes and stays within the free plan's 10 ms CPU limit.
3. `.transform({ segment: "foreground" }).output({ format: "image/webp" })`.
4. Read the result with `result.image({ encoding: "base64" })` and return it as a WebP data URL.

Errors:
- An Images error showing the free monthly limit (code 9422) returns 503 "Background removal has reached its free monthly limit. Keep the original photo for now." with `retryable: false`.
- Any other error returns 502 "Background removal failed." with `retryable: true`.
- The exact error shape from the binding is confirmed during implementation.

Configuration: `"images": { "binding": "IMAGES", "remote": true }`. Local dev therefore calls the real Cloudflare Images, because the offline emulator can't segment. Those calls may count toward the 5,000 a month.

Data URLs stay for now so the closet page doesn't change. Phase 2 moves to binary uploads stored in R2.

## Ask Darling through Gemini's REST API

- `POST https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, with the key in the `x-goog-api-key` header.
- Body: `contents: [{ role: "user", parts: [{ text: prompt }] }]` and `generationConfig: { responseMimeType: "application/json", responseSchema, temperature }`. Temperature is 1 when `avoid` has entries, otherwise 0.7, as today.
- `responseSchema` keeps the same fields. Type names are written as strings (`"OBJECT"`, `"STRING"`, `"ARRAY"`, `"BOOLEAN"`) instead of the SDK's `Type` enum.
- The answer is the joined `candidates[0].content.parts[].text`. It goes through `JSON.parse`, then the unchanged `validateRecommendation`.
- `GEMINI_MODEL` is a Worker variable that defaults to `gemini-3.8-flash`, the current default.

## Rate limiting

- One rate-limit binding, `LIMITER`, with 10 requests per 60 seconds per key. The key is `<path>:<CF-Connecting-IP>`.
- It applies to `/api/remove-background` and `/api/recommend-outfit`.
- Over the limit, the response is 429 `{ error: "Too many requests. Please wait a minute and try again.", retryable: true }`.
- This is best effort. Counts are kept per Cloudflare location, and one report says the free plan doesn't enforce them. Real protection comes with logins in phase 2.

## Front-end changes

- `src/api/config.js`: `API_URL` becomes `""` (same origin), and `VITE_API_URL` goes away. The export stays so the four call sites don't change.
- `src/api/removeBackground.js`: accept `data:image/webp` as well as `data:image/png`, and update the comments.
- `src/pages/MyCloset.jsx`: raise the photo limit from 5 MB to 20 MB, and update the message. "Keep Original Photo" still saves the full-size photo until phase 2 moves photos to R2.
- `vite.config.js`: add the `cloudflare()` plugin. Set the PWA's `workbox.navigateFallbackDenylist: [/^\/api\//]` so the service worker never answers an `/api` page load with the app.
- `eslint.config.js`: ignore `worker/`, which `tsc` checks instead.

## Configuration, secrets and scripts

- **`wrangler.jsonc`:**
  - `name: "outfit-darling"` and `main: "worker/index.ts"`.
  - `compatibility_date`: the implementation date.
  - The assets settings above, the `IMAGES` binding, the `LIMITER` rate limit, and `vars.GEMINI_MODEL`.
  - Observability turned on, so CPU time per request is visible.
- **Secrets:** `GEMINI_API_KEY`, set with `wrangler secret put` in production and in `.dev.vars` locally. Add `.dev.vars*` (except `.dev.vars.example`) and `.wrangler/` to `.gitignore`.
- **Scripts:**

  | Script | Runs |
  |---|---|
  | `dev` | `vite` |
  | `build` | `vite build` |
  | `preview` | `vite preview` |
  | `deploy` | `vite build && wrangler deploy` |
  | `test` | `vitest run` |
  | `typecheck` | `tsc --noEmit` |
  | `lint` | `eslint .` |

- **Types:** the Worker is type-checked against `@cloudflare/workers-types`. The `Bindings` type is written by hand in `worker/index.ts`, so no generated file is needed.
- **Node:** 22.19+, because Wrangler requires it (Vitest and Hono 5 need 22.12+). A `.node-version` file pins Cloudflare's build to Node 24.

## Deployment

1. The user creates a free Cloudflare account and a free-tier Gemini API key in Google AI Studio, with billing off.
2. Connect the fork in the Cloudflare dashboard (Workers Builds). The build command is `npm run build` and the deploy command is `npx wrangler deploy`, on pushes to `main`.
3. Set `GEMINI_API_KEY` as a secret.
4. In the README, update Tech stack, Deployment, Getting started, Environment variables and Other scripts, and point the top link to the new address.

## Testing

Automated tests run with Vitest in Node.

**Style Me's rules (`outfitPicker`):**
- Prefers pieces whose fabric weight suits the weather.
- A piece with no fabric weight fits any weather.
- Prefers pieces tagged with the chosen aesthetic.
- Chooses the right outfit type, including for a closet with only dresses.

**Darling's checks (`darling`):**
- `cleanCloset` drops photos and malformed items.
- `validateRecommendation` drops unknown ids and ids in the wrong slot, adds the "isn't in your closet" limitation, and sets `meetsRequest` to false when anything was dropped.
- `buildPrompt` includes the forecast line when there is one, and the "no forecast" line when there isn't.

**Routes**, called through `app.request` with fake bindings and a stubbed `fetch`:
- **`/api/outfit`:** 400 for an empty closet; the right response shape otherwise.
- **`/api/recommend-outfit`:** 503 with no key; 400 with no request text; 502 when Gemini returns text that isn't JSON; a made-up id from Gemini gets dropped.
- **`/api/remove-background`:**
  - 400 for something that isn't a data URL.
  - A WebP data URL on success.
  - 502 when the binding throws.
  - 503 on the monthly-limit error.
  - 429 when the limiter refuses.
- **`/api/weather`:** 400 without `lat`/`lon`; the hot/mild/cold cut-offs at 80°F and 60°F.
- **Unknown `/api` path:** JSON 404.

**Manual checks** before phase 1 is called done:
- With `npm run dev`, adding a photo produces a cut-out. Style Me!, Ask Darling and Use forecast all work.
- On the deployed site on an iPhone in Safari, the same checks pass. After Add to Home Screen, the app opens offline and still shows the closet.
- In the Cloudflare dashboard, `/api/remove-background` CPU time stays under 10 ms.
- `npm run build`, `npm run lint`, `npm run typecheck` and `npm test` all pass.

## Risks

| Risk | Mitigation |
|---|---|
| Cloudflare's background removal is in beta, and its quality on clothing is unproven | Compare cut-outs of real closet photos during manual testing. Photoroom ($0.02 an image) is the fallback, swapped inside `backgroundRemoval.ts` |
| Base64 work goes over the 10 ms CPU limit | The Images binding decodes and encodes base64 itself; check CPU time in the dashboard; phase 2 moves to binary uploads |
| The error format for the Images monthly limit is unknown | Unknown errors return 502 and can be retried; confirm the format during implementation |
| Rate limiting isn't enforced on the free plan | Hard caps mean no bill; logins arrive in phase 2 |
| Vite 8 with the Cloudflare plugin has a known `require()` problem in external modules | Use plugin 1.21 or later; Hono is ESM-only |
| The `gemini-3.8-flash` model name changes | Change the `GEMINI_MODEL` variable, no code change |
