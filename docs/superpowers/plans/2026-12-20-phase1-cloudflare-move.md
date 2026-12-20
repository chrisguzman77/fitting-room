# Phase 1: Move Outfit Darling to Cloudflare — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run Outfit Darling as one Cloudflare Worker that serves the React app and a Hono API, with background removal from Cloudflare Images in place of the shut-down remove.bg.

**Architecture:** The React/Vite app and the Worker become one npm project at the repo root. `@cloudflare/vite-plugin` runs both in one dev server and builds both. Requests to `/api/*` reach the Hono app in `worker/`; every other path is served from the Vite build, with `index.html` as the single-page-app fallback. The Express server's logic is ported to TypeScript modules under `worker/`, each tested with Vitest in Node against fake Cloudflare bindings.

**Tech Stack:** React 19, Vite 8, vite-plugin-pwa 2, Cloudflare Workers, Hono 5, TypeScript 7 (Worker code only), Vitest 5, Wrangler 4, Cloudflare Images binding, Workers Rate Limiting binding, Gemini REST API, Open-Meteo.

**Spec:** `docs/superpowers/specs/2026-12-20-phase1-cloudflare-move-design.md`

## Global Constraints

- **Branch:** all work happens on `phase-1-cloudflare`.
- **Node:** 22.19.0 or later locally. Cloudflare builds use Node 24, pinned by `.node-version`.
- **Package versions:** install exactly these ranges:
  - `hono@^5.0.3`
  - `wrangler@^4.176.0`
  - `@cloudflare/vite-plugin@^1.72.3` (not 2.x: 2.0 stopped reading `wrangler.jsonc` and needs `cloudflare.config.ts`; moving to that format, with `npx cf migrate`, is left for later)
  - `@cloudflare/workers-types@^5.20261217.1`
  - `typescript@^7.1.2`
  - `vitest@^5.1.2`
  - The existing `vite@^8.3.0`, `vite-plugin-pwa@^2.0.0` and `react@^19` stay.
- **Plan and CPU:** the Workers Free plan allows 10 ms of CPU per request. Worker code must never loop over photo bytes in JavaScript: base64 decoding and encoding is left to the Images binding (`encoding: "base64"`).
- **Languages and style:** Worker code is TypeScript in `worker/`, with semicolons and single quotes. The React app stays JavaScript in `src/`, matching each file's existing style.
- **API shapes:** request and response shapes match the Express server, except that `/api/remove-background` returns `data:image/webp;base64,…` (it used to be PNG). Error strings are exactly as written in this plan.
- **Wrangler settings:**
  - `compatibility_date` is `"2026-12-20"`.
  - The Gemini model comes only from `vars.GEMINI_MODEL` in `wrangler.jsonc` (`"gemini-3.8-flash"`).
- **Secrets:** `.dev.vars` holds secrets locally and is never committed.
- **Commit messages:** every one ends with a blank line followed by a `Co-Authored-By: Claude <model> <noreply@anthropic.com>` line naming the model that wrote the commit (the commit steps below show `Claude Opus 5.5`; a subagent uses the line its own harness gives it).

## File map

| File | Status | Responsibility |
|---|---|---|
| `package.json`, `package-lock.json` | Moved from `client/`, edited | One project: scripts, engines, dependencies |
| `index.html`, `public/`, `src/` | Moved from `client/` | The React app |
| `vite.config.js` | Moved, edited | React + Cloudflare + PWA plugins |
| `eslint.config.js` | Moved, edited | Lints the JavaScript app; ignores build output |
| `wrangler.jsonc` | New | Worker name, entry, assets routing, bindings, vars |
| `tsconfig.json` | New | Type-checks `worker/` (not its tests) against Workers types |
| `vitest.config.js` | New | Runs `worker/**/*.test.ts` in Node |
| `.node-version`, `.dev.vars.example` | New | Build Node version; local-secrets template |
| `.gitignore` | Edited | Merges `client/.gitignore`; ignores `.wrangler/` and `.dev.vars*` |
| `worker/index.ts` | New | Hono app: body limit, rate limit, routes, JSON 404/500 |
| `worker/test-helpers.ts` | New | Fake bindings and request helpers for tests |
| `worker/outfitPicker.ts` | New | Style Me! rule-based picker |
| `worker/darling.ts` | New | Ask Darling prompt, schema, validation |
| `worker/gemini.ts` | New | One Gemini REST call returning parsed JSON |
| `worker/backgroundRemoval.ts` | New | Cloudflare Images cut-out and error mapping |
| `worker/weather.ts` | New | Open-Meteo forecast and hot/mild/cold label |
| `src/api/config.js`, `src/api/removeBackground.js`, `src/pages/MyCloset.jsx` | Edited | Same-origin API, WebP cut-outs, 20 MB photo limit |
| `server/`, `client/` | Deleted | Replaced by the above |
| `README.md` | Edited | New stack, setup, scripts, deployment |

---

### Task 1: One project at the repo root, with a Worker skeleton

**Files:**
- Move: `client/{src,public,index.html,vite.config.js,eslint.config.js,package.json,package-lock.json}` → repo root
- Delete: `client/README.md`, `client/.env.example`, `client/.gitignore`
- Create: `wrangler.jsonc`, `tsconfig.json`, `vitest.config.js`, `.node-version`, `.dev.vars.example`, `worker/index.ts`, `worker/test-helpers.ts`, `worker/index.test.ts`
- Modify: `.gitignore`, `package.json`, `vite.config.js`, `eslint.config.js`

**Interfaces:**
- Produces, in `worker/index.ts`:
  - `export interface Bindings { IMAGES: ImagesBinding; LIMITER: RateLimit; GEMINI_API_KEY?: string; GEMINI_MODEL: string }`
  - `export type AppEnv = { Bindings: Bindings }`
  - `export default app`, a `Hono<AppEnv>`
- Produces, in `worker/test-helpers.ts`:
  - `rateLimiter(success: boolean): RateLimit`
  - `testEnv(overrides?: Partial<Bindings>): Bindings`
  - `postJson(body: unknown): RequestInit`

- [ ] **Step 1: Move the app to the repo root**

```bash
git mv client/src src
git mv client/public public
git mv client/index.html index.html
git mv client/vite.config.js vite.config.js
git mv client/eslint.config.js eslint.config.js
git mv client/package.json package.json
git mv client/package-lock.json package-lock.json
git rm -q client/README.md client/.env.example client/.gitignore
ls client 2>/dev/null || echo "client/ is gone"
```

Expected: `client/ is gone`.

- [ ] **Step 2: Merge the client ignore rules and ignore Cloudflare's local files**

Append to the end of `.gitignore`:

```gitignore

# Merged from client/.gitignore
pnpm-debug.log*
dist-ssr
*.local
.vscode/*
!.vscode/extensions.json
.idea
.DS_Store
*.suo
*.ntvs*
*.njsproj
*.sln
*.sw?

# Cloudflare Workers
.wrangler/
.dev.vars*
!.dev.vars.example
```

- [ ] **Step 3: Install the Worker dependencies**

```bash
npm install hono@^5.0.3
npm install -D wrangler@^4.176.0 @cloudflare/vite-plugin@^1.72.3 @cloudflare/workers-types@^5.20261217.1 typescript@^7.1.2 vitest@^5.1.2
```

Expected: both finish without `ERESOLVE` errors.

- [ ] **Step 4: Rename the package and set its scripts and engines**

In `package.json`, replace this block:

```json
  "name": "client",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "lint": "eslint .",
    "preview": "vite preview"
  },
```

with:

```json
  "name": "outfit-darling",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "engines": {
    "node": ">=22.19.0"
  },
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "deploy": "vite build && wrangler deploy",
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "lint": "eslint ."
  },
```

Then run `npm install` once more so `package-lock.json` picks up the new name.

- [ ] **Step 5: Add the Worker, TypeScript, Vitest and Node config files**

Create `wrangler.jsonc`:

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "outfit-darling",
  "main": "./worker/index.ts",
  "compatibility_date": "2026-12-20",
  "upload_source_maps": true,
  "assets": {
    // Unknown paths get index.html, so the React app handles them.
    "not_found_handling": "single-page-application",
    // API requests always reach the Worker, even page loads such as future sign-in callbacks.
    "run_worker_first": ["/api/*"]
  },
  // Remote so `npm run dev` uses real Cloudflare Images: the offline emulator can't remove backgrounds.
  "images": { "binding": "IMAGES", "remote": true },
  "ratelimits": [
    { "name": "LIMITER", "namespace_id": "1001", "simple": { "limit": 10, "period": 60 } }
  ],
  "vars": { "GEMINI_MODEL": "gemini-3.8-flash" },
  "observability": { "enabled": true }
}
```

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "types": ["@cloudflare/workers-types"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true
  },
  "include": ["worker"],
  "exclude": ["worker/**/*.test.ts"]
}
```

Create `vitest.config.js`:

```js
import { defineConfig } from 'vitest/config'

// Worker tests run in Node with fake Cloudflare bindings, so the app's Vite plugins aren't loaded here.
export default defineConfig({
  test: {
    include: ['worker/**/*.test.ts'],
    environment: 'node',
  },
})
```

Create `.node-version`:

```
24
```

Create `.dev.vars.example`:

```
# Copy this file to .dev.vars for local development (.dev.vars is gitignored).
# In production, set the key with: npx wrangler secret put GEMINI_API_KEY
GEMINI_API_KEY=
```

- [ ] **Step 6: Add the Cloudflare plugin to Vite and keep the service worker away from /api**

In `vite.config.js`, replace:

```js
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
```

with:

```js
import react from '@vitejs/plugin-react'
import { cloudflare } from '@cloudflare/vite-plugin'
import { VitePWA } from 'vite-plugin-pwa'
```

Then replace:

```js
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
```

with:

```js
  plugins: [
    react(),
    cloudflare(),
    VitePWA({
      registerType: 'autoUpdate',
      // The Worker answers /api/*, so the service worker must never serve the app page there.
      workbox: {
        navigateFallbackDenylist: [/^\/api\//],
      },
      manifest: {
```

- [ ] **Step 7: Keep ESLint out of Cloudflare's local build folder**

In `eslint.config.js`, replace `globalIgnores(['dist']),` with:

```js
  globalIgnores(['dist', '.wrangler', 'worker', 'server']),
```

(`worker/` is TypeScript, checked by `npm run typecheck` instead. `server/` is the old Node-only Express code, which this config never covered; Task 7 deletes it and removes `'server'` from this list.)

- [ ] **Step 8: Write the test helpers**

Create `worker/test-helpers.ts`:

```ts
import type { Bindings } from './index';

// Fake Cloudflare bindings so tests can call the Hono app directly in Node.

export function rateLimiter(success: boolean): RateLimit {
  return { limit: async () => ({ success }) };
}

export function testEnv(overrides: Partial<Bindings> = {}): Bindings {
  return {
    IMAGES: {} as ImagesBinding,
    LIMITER: rateLimiter(true),
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-test',
    ...overrides,
  };
}

export function postJson(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
    body: JSON.stringify(body),
  };
}
```

- [ ] **Step 9: Write the failing tests**

Create `worker/index.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import app from './index';
import { testEnv } from './test-helpers';

describe('worker app', () => {
  it('reports health', async () => {
    const res = await app.request('/api/health', {}, testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', message: 'The Fitting Room backend is running!' });
  });

  it('answers unknown API paths with a JSON 404', async () => {
    const res = await app.request('/api/nope', {}, testEnv());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found.' });
  });

  it('refuses bodies over 15 MB', async () => {
    const res = await app.request(
      '/api/outfit',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(15 * 1024 * 1024 + 1) },
      testEnv(),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'That upload is too large.', retryable: false });
  });
});
```

- [ ] **Step 10: Run the tests to make sure they fail**

Run: `npm test`
Expected: FAIL, because `./index` cannot be resolved.

- [ ] **Step 11: Write the Worker skeleton**

Create `worker/index.ts`:

```ts
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

// Everything the Worker gets from Cloudflare (see wrangler.jsonc). GEMINI_API_KEY is a secret:
// `.dev.vars` locally, `npx wrangler secret put GEMINI_API_KEY` in production.
export interface Bindings {
  IMAGES: ImagesBinding;
  LIMITER: RateLimit;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL: string;
}

export type AppEnv = { Bindings: Bindings };

// Same cap the Express server had. A resized clothing photo is well under 1 MB.
const MAX_BODY_BYTES = 15 * 1024 * 1024;

const app = new Hono<AppEnv>();

app.use(
  '/api/*',
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'That upload is too large.', retryable: false }, 413),
  }),
);

app.get('/api/health', (c) => c.json({ status: 'ok', message: 'The Fitting Room backend is running!' }));

app.notFound((c) => c.json({ error: 'Not found.' }, 404));

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: 'Something went wrong.' }, 500);
});

export default app;
```

- [ ] **Step 12: Run the tests, type check, lint and build**

```bash
npm test
npm run typecheck
npm run lint
npm run build
ls dist dist/client
```

Expected:
- `npm test`: 3 tests pass.
- `npm run typecheck` and `npm run lint`: exit 0 with no errors. The app code under `src/` is unchanged by this task, so if lint reports a problem there, it was already present: record it in the task report rather than fixing it.
- `npm run build`: succeeds.
- `dist`: contains `client` and one Worker output folder.
- `dist/client`: contains `index.html` and `sw.js`.

- [ ] **Step 13: Commit**

```bash
git add -A
git commit -m "$(cat <<'EOF'
Make the repo one Cloudflare Worker project with a Hono skeleton

Move the React app from client/ to the repo root, add the Cloudflare
Vite plugin, wrangler config, Worker types, Vitest, and a Hono app with
/api/health, a 15 MB body limit and JSON 404/500 responses.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Style Me! picker and `POST /api/outfit`

**Files:**
- Create: `worker/outfitPicker.ts`, `worker/outfitPicker.test.ts`
- Modify: `worker/index.ts`, `worker/index.test.ts`

**Interfaces:**
- Consumes: `app`, `AppEnv`, `testEnv`, `postJson` (Task 1).
- Produces, in `worker/outfitPicker.ts`:
  - `export interface ClosetItem { id?: unknown; category?: unknown; warmth?: unknown; tags?: unknown; [key: string]: unknown }`
  - `export type OutfitType = 'separates' | 'dress'`
  - `export interface PickedOutfit { type: OutfitType; top: ClosetItem | null; bottom: ClosetItem | null; dress: ClosetItem | null; shoes: ClosetItem | null }`
  - `export function pickOutfit(closet: ClosetItem[], aesthetic?: unknown, weather?: unknown, mode?: unknown): PickedOutfit`
- Produces, in `worker/index.ts`: `readJson(req: { json(): Promise<unknown> }): Promise<Record<string, unknown>>`, a module-private helper that later tasks reuse.

- [ ] **Step 1: Write the failing picker tests**

Create `worker/outfitPicker.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { pickOutfit } from './outfitPicker';
import type { ClosetItem } from './outfitPicker';

const top = (id: string, warmth: string | null, tags: string[] = []): ClosetItem => ({ id, category: 'top', warmth, tags });

describe('pickOutfit', () => {
  it('prefers pieces whose fabric weight suits the weather', () => {
    const closet = [top('warm-top', 'warm'), top('light-top', 'light')];
    expect(pickOutfit(closet, undefined, 'hot').top?.id).toBe('light-top');
  });

  it('treats a piece with no fabric weight as fitting any weather', () => {
    const closet = [top('light-top', 'light'), top('any-top', null)];
    expect(pickOutfit(closet, undefined, 'cold').top?.id).toBe('any-top');
  });

  it('falls back to every piece when none suits the weather', () => {
    expect(pickOutfit([top('light-top', 'light')], undefined, 'cold').top?.id).toBe('light-top');
  });

  it('prefers pieces tagged with the chosen aesthetic, ignoring its case', () => {
    const closet = [top('plain', 'medium'), top('y2k-top', 'medium', ['y2k'])];
    expect(pickOutfit(closet, 'Y2K', 'mild').top?.id).toBe('y2k-top');
  });

  it('builds a dress outfit when asked, leaving top and bottom empty', () => {
    const closet: ClosetItem[] = [
      top('t1', 'light'),
      { id: 'd1', category: 'dress', warmth: 'light' },
      { id: 's1', category: 'shoes', warmth: null },
    ];
    expect(pickOutfit(closet, undefined, undefined, 'dress')).toMatchObject({
      type: 'dress',
      top: null,
      bottom: null,
      dress: { id: 'd1' },
      shoes: { id: 's1' },
    });
  });

  it('chooses a dress outfit by itself when the closet only has dresses', () => {
    expect(pickOutfit([{ id: 'd1', category: 'dress' }]).type).toBe('dress');
  });

  it('chooses separates by default and leaves missing slots empty', () => {
    expect(pickOutfit([top('t1', 'light')])).toEqual({
      type: 'separates',
      top: top('t1', 'light'),
      bottom: null,
      dress: null,
      shoes: null,
    });
  });
});
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `npx vitest run worker/outfitPicker.test.ts`
Expected: FAIL, because `./outfitPicker` cannot be resolved.

- [ ] **Step 3: Port the picker**

Create `worker/outfitPicker.ts`:

```ts
// "Style Me!": the rule-based outfit picker (ported from server/outfitPicker.js).

export interface ClosetItem {
  id?: unknown;
  category?: unknown;
  warmth?: unknown;
  tags?: unknown;
  [key: string]: unknown;
}

export type OutfitType = 'separates' | 'dress';

export interface PickedOutfit {
  type: OutfitType;
  top: ClosetItem | null;
  bottom: ClosetItem | null;
  dress: ClosetItem | null;
  shoes: ClosetItem | null;
}

// Which warmth levels make sense for each kind of weather.
const warmthForWeather: Record<string, string[]> = {
  hot: ['light'],
  mild: ['light', 'medium'],
  cold: ['medium', 'warm'],
};

// Grab a random item from a list.
function randomFrom<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

// Pick the best item for ONE category (like "top" or "shoes").
function pickItem(closet: ClosetItem[], category: string, aesthetic: unknown, weather: unknown): ClosetItem | null {
  // 1. Only keep items in this category.
  const items = closet.filter((item) => item.category === category);
  if (items.length === 0) return null;

  // 2. Prefer items that fit the weather.
  // Items with no warmth (shoes have no fabric weight) fit any weather.
  const okWarmth =
    typeof weather === 'string' && Object.hasOwn(warmthForWeather, weather) ? warmthForWeather[weather] : null;
  const weatherMatches = okWarmth
    ? items.filter((item) => !item.warmth || okWarmth.includes(String(item.warmth)))
    : [];
  const pool = weatherMatches.length > 0 ? weatherMatches : items;

  // 3. Of those, prefer items tagged with the chosen aesthetic.
  const wanted = typeof aesthetic === 'string' ? aesthetic.toLowerCase() : '';
  const styleMatches = pool.filter((item) => Array.isArray(item.tags) && item.tags.includes(wanted));

  // 4. Pick randomly from the best matches, so "shuffle" gives new outfits.
  return randomFrom(styleMatches.length > 0 ? styleMatches : pool);
}

// Decide between top + bottom and a dress.
// Without a mode, keep top/bottom/shoes unless the closet only has dresses.
function chooseType(closet: ClosetItem[], mode: unknown): OutfitType {
  if (mode === 'separates' || mode === 'dress') return mode;
  const has = (category: string) => closet.some((item) => item.category === category);
  return !has('top') && !has('bottom') && has('dress') ? 'dress' : 'separates';
}

// Build a whole outfit: a top + bottom or a dress, plus one pair of shoes.
// Slots that don't belong to the chosen type are null.
export function pickOutfit(closet: ClosetItem[], aesthetic?: unknown, weather?: unknown, mode?: unknown): PickedOutfit {
  const type = chooseType(closet, mode);
  return {
    type,
    top: type === 'separates' ? pickItem(closet, 'top', aesthetic, weather) : null,
    bottom: type === 'separates' ? pickItem(closet, 'bottom', aesthetic, weather) : null,
    dress: type === 'dress' ? pickItem(closet, 'dress', aesthetic, weather) : null,
    shoes: pickItem(closet, 'shoes', aesthetic, weather),
  };
}
```

- [ ] **Step 4: Run the picker tests**

Run: `npx vitest run worker/outfitPicker.test.ts`
Expected: 7 tests pass.

- [ ] **Step 5: Write the failing route tests**

In `worker/index.test.ts`, change the helper import to:

```ts
import { postJson, testEnv } from './test-helpers';
```

Then append to the end of the file:

```ts
describe('POST /api/outfit', () => {
  it('rejects an empty closet', async () => {
    const res = await app.request('/api/outfit', postJson({ closet: [] }), testEnv());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send a closet with at least one item.' });
  });

  it('returns an outfit built from the closet', async () => {
    const closet = [
      { id: 't1', category: 'top' },
      { id: 'b1', category: 'bottom' },
      { id: 's1', category: 'shoes' },
    ];
    const res = await app.request('/api/outfit', postJson({ closet, mode: 'separates' }), testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 'separates', top: closet[0], bottom: closet[1], dress: null, shoes: closet[2] });
  });
});
```

Run: `npm test`
Expected: the two new tests FAIL with status 404.

- [ ] **Step 6: Add the JSON helper and the route**

In `worker/index.ts`, add this import after `import { bodyLimit } from 'hono/body-limit';`:

```ts
import { pickOutfit, type ClosetItem } from './outfitPicker';
```

Add this helper directly below `const app = new Hono<AppEnv>();`:

```ts
// Parse a JSON body. Anything that isn't a JSON object becomes {}, so each route's checks reject it.
async function readJson(req: { json(): Promise<unknown> }): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}
```

Add this route directly above `app.notFound(`:

```ts
// "Style Me!": the frontend sends the closet (without photos) and the user's choices.
app.post('/api/outfit', async (c) => {
  // mode is optional: 'separates' (top + bottom) or 'dress'.
  const { closet, aesthetic, weather, mode } = await readJson(c.req);

  if (!Array.isArray(closet) || closet.length === 0) {
    return c.json({ error: 'Please send a closet with at least one item.' }, 400);
  }

  const items = closet.filter((item): item is ClosetItem => typeof item === 'object' && item !== null);
  return c.json(pickOutfit(items, aesthetic, weather, mode));
});
```

- [ ] **Step 7: Run the tests and type check**

```bash
npm test
npm run typecheck
```

Expected: all tests pass (12), and the type check exits 0.

- [ ] **Step 8: Commit**

```bash
git add worker
git commit -m "$(cat <<'EOF'
Port the Style Me! outfit picker to the Worker

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Ask Darling's prompt, schema and checks

**Files:**
- Create: `worker/darling.ts`, `worker/darling.test.ts`

**Interfaces:**
- Produces, in `worker/darling.ts`:
  - `export interface StylistItem { id: string; name: string; category: string; color: string; warmth: string; tags: string[] }`
  - `export interface PromptInput { closet: StylistItem[]; request?: unknown; occasion?: unknown; aesthetic?: unknown; weather?: unknown; forecast?: unknown; today?: unknown; avoid?: unknown }`
  - `export interface Recommendation { mode: 'separates' | 'dress'; top: string | null; bottom: string | null; dress: string | null; shoes: string | null; accessories: string[]; selectedItemIds: string[]; understood: Record<string, string>; explanation: string; stylingTips: string[]; limitations: string[]; missingPieces: string[]; meetsRequest: boolean; stylistComment: string }`
  - `export function cleanCloset(closet: unknown[]): StylistItem[]`
  - `export const responseSchema` (a plain object)
  - `export function buildPrompt(input: PromptInput): string`
  - `export function validateRecommendation(raw: unknown, closet: StylistItem[]): Recommendation`

- [ ] **Step 1: Write the failing tests**

Create `worker/darling.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { buildPrompt, cleanCloset, validateRecommendation } from './darling';
import type { StylistItem } from './darling';

const item = (id: string, category: string): StylistItem => ({ id, name: id, category, color: '', warmth: '', tags: [] });
const closet = [
  item('t1', 'top'),
  item('b1', 'bottom'),
  item('s1', 'shoes'),
  item('d1', 'dress'),
  item('a1', 'accessory'),
  item('a2', 'accessory'),
  item('a3', 'accessory'),
  item('a4', 'accessory'),
];

describe('cleanCloset', () => {
  it('keeps only what the stylist needs and drops malformed items', () => {
    const cleaned = cleanCloset([
      { id: 't1', category: 'top', name: '  Pink Tee ', color: 'pink', warmth: 'light', tags: ['cute'], image: 'data:image/png;base64,AAAA' },
      { category: 'top' },
      { id: 'x' },
      null,
      'nope',
    ]);
    expect(cleaned).toEqual([{ id: 't1', name: 'Pink Tee', category: 'top', color: 'pink', warmth: 'light', tags: ['cute'] }]);
  });

  it('caps the closet at 300 items', () => {
    const big = Array.from({ length: 301 }, (_, i) => ({ id: `t${i}`, category: 'top' }));
    expect(cleanCloset(big)).toHaveLength(300);
  });
});

describe('validateRecommendation', () => {
  it('keeps a complete outfit from the closet', () => {
    const result = validateRecommendation(
      { mode: 'separates', top: 't1', bottom: 'b1', shoes: 's1', accessories: [], explanation: 'Cute!', meetsRequest: true },
      closet,
    );
    expect(result).toMatchObject({
      mode: 'separates',
      top: 't1',
      bottom: 'b1',
      dress: null,
      shoes: 's1',
      selectedItemIds: ['t1', 'b1', 's1'],
      limitations: [],
      meetsRequest: true,
      stylistComment: 'Cute!',
    });
  });

  it('drops made-up ids and ids in the wrong slot, and says so', () => {
    const result = validateRecommendation(
      { mode: 'separates', top: 't1', bottom: 'd1', shoes: 'ghost', accessories: [], meetsRequest: true },
      closet,
    );
    expect(result).toMatchObject({ top: 't1', bottom: null, shoes: null, selectedItemIds: ['t1'], meetsRequest: false });
    expect(result.limitations).toEqual(["Darling mentioned a piece that isn't in your closet, so it was left out."]);
  });

  it('ignores the slots of the mode it did not choose', () => {
    const result = validateRecommendation(
      { mode: 'dress', dress: 'd1', shoes: 's1', top: 't1', accessories: [], meetsRequest: true },
      closet,
    );
    expect(result).toMatchObject({ mode: 'dress', top: null, dress: 'd1', shoes: 's1', meetsRequest: true });
  });

  it('keeps at most three accessories', () => {
    const result = validateRecommendation({ mode: 'separates', top: 't1', accessories: ['a1', 'a2', 'a3', 'a4'] }, closet);
    expect(result.accessories).toEqual(['a1', 'a2', 'a3']);
  });

  it('explains when nothing in the closet works', () => {
    const result = validateRecommendation({}, closet);
    expect(result.selectedItemIds).toEqual([]);
    expect(result.limitations).toEqual(["Darling couldn't find pieces in your closet that work for this request."]);
    expect(result.meetsRequest).toBe(false);
  });
});

describe('buildPrompt', () => {
  it('includes the request, the date, the forecast and the wardrobe', () => {
    const prompt = buildPrompt({
      closet: [item('t1', 'top')],
      request: 'Brunch with friends',
      today: '2026-12-20',
      forecast: { date: '2026-12-24', high: 71.6, low: 50.2, rainChance: 30 },
    });
    expect(prompt).toContain('"""Brunch with friends"""');
    expect(prompt).toContain("Today's date: 2026-12-20.");
    expect(prompt).toContain('Forecast for 2026-12-24: high 72°F, low 50°F, 30% chance of rain.');
    expect(prompt).toContain(JSON.stringify([item('t1', 'top')]));
  });

  it('tells Darling not to invent a forecast when there is none', () => {
    const prompt = buildPrompt({ closet: [], request: 'Class' });
    expect(prompt).toContain('No forecast was provided. Only use weather the user described or picked; never invent a forecast.');
  });
});
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `npx vitest run worker/darling.test.ts`
Expected: FAIL, because `./darling` cannot be resolved.

- [ ] **Step 3: Port the Darling module**

Create `worker/darling.ts`. The prompt lines are copied word for word from `server/darling.js`:

```ts
// "Ask Darling": the prompt, response shape and safety checks for Gemini outfit recommendations
// (ported from server/darling.js). Kept apart from the route so it can be tested without calling Gemini.

type Mode = 'separates' | 'dress';
type Slot = 'top' | 'bottom' | 'dress' | 'shoes';
type Data = Record<string, unknown>;

// Which slots each outfit type uses. Accessories are always optional.
const SLOTS: Record<Mode, Slot[]> = {
  separates: ['top', 'bottom', 'shoes'],
  dress: ['dress', 'shoes'],
};
const MAX_ITEMS = 300;

export interface StylistItem {
  id: string;
  name: string;
  category: string;
  color: string;
  warmth: string;
  tags: string[];
}

export interface PromptInput {
  closet: StylistItem[];
  request?: unknown;
  occasion?: unknown;
  aesthetic?: unknown;
  weather?: unknown;
  forecast?: unknown;
  today?: unknown;
  avoid?: unknown;
}

export interface Recommendation {
  mode: Mode;
  top: string | null;
  bottom: string | null;
  dress: string | null;
  shoes: string | null;
  accessories: string[];
  selectedItemIds: string[];
  understood: Record<string, string>;
  explanation: string;
  stylingTips: string[];
  limitations: string[];
  missingPieces: string[];
  meetsRequest: boolean;
  stylistComment: string;
}

function isData(value: unknown): value is Data {
  return typeof value === 'object' && value !== null;
}

function clip(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function stringList(value: unknown, maxItems = 5, maxLength = 240): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((text) => clip(text, maxLength)).filter(Boolean).slice(0, maxItems);
}

// Keep only the item info the stylist needs (never photos), and only well-formed items.
export function cleanCloset(closet: unknown[]): StylistItem[] {
  return closet
    .filter(
      (item): item is Data & { id: string; category: string } =>
        isData(item) && typeof item.id === 'string' && typeof item.category === 'string',
    )
    .slice(0, MAX_ITEMS)
    .map((item) => ({
      id: item.id,
      name: clip(item.name, 80),
      category: item.category,
      color: clip(item.color, 40),
      warmth: clip(item.warmth, 20),
      tags: stringList(item.tags, 10, 40),
    }));
}

// Gemini's structured-output schema. The type names are the REST API's strings
// (the same values as the SDK's Type enum).
export const responseSchema = {
  type: 'OBJECT',
  properties: {
    understood: {
      type: 'OBJECT',
      description: 'Short phrases for what the user asked for. Empty string when unknown.',
      properties: {
        occasion: { type: 'STRING' },
        dressCode: { type: 'STRING' },
        weather: { type: 'STRING' },
        aesthetic: { type: 'STRING' },
        colors: { type: 'STRING' },
        formality: { type: 'STRING' },
        notes: { type: 'STRING' },
      },
    },
    mode: { type: 'STRING', enum: ['separates', 'dress'] },
    top: { type: 'STRING', description: 'Closet id of a "top" item, or "".' },
    bottom: { type: 'STRING', description: 'Closet id of a "bottom" item, or "".' },
    dress: { type: 'STRING', description: 'Closet id of a "dress" item, or "".' },
    shoes: { type: 'STRING', description: 'Closet id of a "shoes" item, or "".' },
    accessories: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Closet ids of "accessory" items.' },
    explanation: { type: 'STRING' },
    stylingTips: { type: 'ARRAY', items: { type: 'STRING' } },
    limitations: { type: 'ARRAY', items: { type: 'STRING' } },
    missingPieces: { type: 'ARRAY', items: { type: 'STRING' } },
    meetsRequest: { type: 'BOOLEAN' },
  },
  required: [
    'understood', 'mode', 'top', 'bottom', 'dress', 'shoes', 'accessories',
    'explanation', 'stylingTips', 'limitations', 'missingPieces', 'meetsRequest',
  ],
};

function describeForecast(forecast: unknown): string {
  if (!isData(forecast)) return '';
  const high = Number(forecast.high);
  const low = Number(forecast.low);
  if (!Number.isFinite(high) || !Number.isFinite(low)) return '';
  const rain = Number(forecast.rainChance);
  const rainText = Number.isFinite(rain) ? `, ${Math.round(rain)}% chance of rain` : '';
  return `Forecast for ${clip(forecast.date, 10) || 'the day'}: high ${Math.round(high)}°F, low ${Math.round(low)}°F${rainText}.`;
}

export function buildPrompt({ closet, request, occasion, aesthetic, weather, forecast, today, avoid }: PromptInput): string {
  const lines = [
    'You are Darling, the warm, witty personal stylist in "Outfit Darling", a 90s/Y2K-inspired dress-up closet app.',
    `Today's date: ${clip(today, 10) || new Date().toISOString().slice(0, 10)}.`,
    '',
    "THE USER'S REQUEST (their own words, the most important input):",
    `"""${clip(request, 600) || 'Something cute for today.'}"""`,
  ];

  if (clip(occasion, 80)) lines.push(`Occasion picked in the app: ${clip(occasion, 80)}.`);
  if (clip(aesthetic, 80)) lines.push(`Aesthetic picked in the app: ${clip(aesthetic, 80)}.`);
  if (typeof weather === 'string' && ['hot', 'mild', 'cold'].includes(weather)) {
    lines.push(`Weather picked in the app: ${weather}. If the user's own words describe the weather differently, follow the user's words.`);
  }
  const forecastText = describeForecast(forecast);
  lines.push(
    forecastText
      ? `${forecastText} If the user's own words describe the weather differently, follow the user's words.`
      : 'No forecast was provided. Only use weather the user described or picked; never invent a forecast.',
  );

  const previous = Array.isArray(avoid) ? avoid.filter(Array.isArray).slice(-5) : [];
  if (previous.length > 0) {
    lines.push(
      `Combinations already suggested (pick a noticeably different one if the wardrobe allows, keeping the same requirements): ${JSON.stringify(previous)}`,
    );
  }

  lines.push(
    '',
    "THE USER'S WARDROBE (the ONLY clothes you may use):",
    JSON.stringify(closet),
    '',
    'How to style:',
    '1. Work out the occasion, dress code, weather or temperature, aesthetic, colors, theme, formality, comfort needs and any explicit likes or dislikes. Put short phrases in "understood" ("" when unknown).',
    '2. Consider both outfit modes and pick the one that suits the request best:',
    '   - "separates": one "top", one "bottom" and one "shoes".',
    '   - "dress": one "dress" and one "shoes".',
    '3. Use ONLY ids that appear in the wardrobe, copied exactly. Each id must belong to an item whose category matches its slot. Never invent items or ids.',
    '4. Use "" for a slot when nothing in the wardrobe suits it, and for every slot of the mode you did not choose.',
    '5. "accessories": 0 to 3 ids of items with category "accessory", only if they help. Accessories are optional.',
    '6. Be honest. If the wardrobe cannot meet the request (for example a black-tie event when the user only owns jeans and casual tops), set "meetsRequest" to false, say plainly in "limitations" that the outfit does not meet the dress code, list what is missing in "missingPieces" as general descriptions (like "floor-length evening gown"), and you may still pick the closest available pieces. Never claim an outfit meets a dress code it does not.',
    '7. "explanation": 2 or 3 friendly sentences on why this outfit works for the request. Refer to pieces by their names.',
    '8. "stylingTips": 0 to 3 short, practical tips (tucking, layering, how to wear it).',
  );

  return lines.join('\n');
}

// Never trust the model's ids: keep only ids that exist in this closet and match their slot.
export function validateRecommendation(raw: unknown, closet: StylistItem[]): Recommendation {
  const answer: Data = isData(raw) ? raw : {};
  const byId = new Map(closet.map((item) => [item.id, item]));
  const mode: Mode = answer.mode === 'dress' ? 'dress' : 'separates';
  const outfit: Pick<Recommendation, Slot | 'accessories'> = {
    top: null,
    bottom: null,
    dress: null,
    shoes: null,
    accessories: [],
  };
  let invalid = 0;

  for (const slot of SLOTS[mode]) {
    const id = clip(answer[slot]);
    if (!id) continue;
    if (byId.get(id)?.category === slot) outfit[slot] = id;
    else invalid += 1;
  }

  for (const value of Array.isArray(answer.accessories) ? answer.accessories : []) {
    const id = clip(value);
    if (!id) continue;
    if (byId.get(id)?.category === 'accessory' && !outfit.accessories.includes(id)) {
      if (outfit.accessories.length < 3) outfit.accessories.push(id);
    } else {
      invalid += 1;
    }
  }

  const selectedItemIds = [...SLOTS[mode].map((slot) => outfit[slot]), ...outfit.accessories].filter(
    (id): id is string => Boolean(id),
  );
  const limitations = stringList(answer.limitations, 5, 300);
  if (invalid > 0) limitations.push("Darling mentioned a piece that isn't in your closet, so it was left out.");
  if (selectedItemIds.length === 0 && limitations.length === 0) {
    limitations.push("Darling couldn't find pieces in your closet that work for this request.");
  }

  const understoodRaw: Data = isData(answer.understood) ? answer.understood : {};
  const understood: Record<string, string> = {};
  for (const key of ['occasion', 'dressCode', 'weather', 'aesthetic', 'colors', 'formality', 'notes']) {
    understood[key] = clip(understoodRaw[key], 60);
  }
  const explanation = clip(answer.explanation, 700);

  return {
    mode,
    ...outfit,
    selectedItemIds,
    understood,
    explanation,
    stylingTips: stringList(answer.stylingTips, 3, 240),
    limitations,
    missingPieces: stringList(answer.missingPieces, 5, 80),
    meetsRequest: answer.meetsRequest === true && invalid === 0 && selectedItemIds.length > 0,
    // Kept so the original { selectedItemIds, stylistComment } response shape still works.
    stylistComment: explanation,
  };
}
```

- [ ] **Step 4: Run the tests and type check**

```bash
npx vitest run worker/darling.test.ts
npm run typecheck
```

Expected: 9 tests pass, and the type check exits 0.

- [ ] **Step 5: Commit**

```bash
git add worker/darling.ts worker/darling.test.ts
git commit -m "$(cat <<'EOF'
Port Ask Darling's prompt, schema and validation to the Worker

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: Gemini call, rate limiting and `POST /api/recommend-outfit`

**Files:**
- Create: `worker/gemini.ts`, `worker/gemini.test.ts`
- Modify: `worker/index.ts`, `worker/index.test.ts`

**Interfaces:**
- Consumes: `cleanCloset`, `buildPrompt`, `responseSchema`, `validateRecommendation` (Task 3); `readJson`, `AppEnv` (Tasks 1–2); `testEnv`, `postJson`, `rateLimiter` (Task 1).
- Produces, in `worker/gemini.ts`:
  - `export class GeminiAnswerError extends Error`
  - `export interface GeminiRequest { apiKey: string; model: string; prompt: string; responseSchema: object; temperature: number }`
  - `export function generateJson(request: GeminiRequest): Promise<unknown>`
- Produces, in `worker/index.ts`: `rateLimit`, a module-private `MiddlewareHandler<AppEnv>` that Task 5 reuses.

- [ ] **Step 1: Write the failing Gemini tests**

Create `worker/gemini.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiAnswerError, generateJson } from './gemini';

const request = { apiKey: 'k', model: 'gemini-test', prompt: 'hi', responseSchema: { type: 'OBJECT' }, temperature: 0.7 };

function geminiReply(...texts: string[]) {
  return Response.json({ candidates: [{ content: { parts: texts.map((text) => ({ text })) } }] });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('generateJson', () => {
  it('sends the prompt, schema and temperature to the chosen model', async () => {
    const fetchMock = vi.fn(async () => geminiReply('{"ok":true}'));
    vi.stubGlobal('fetch', fetchMock);

    expect(await generateJson(request)).toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', 'x-goog-api-key': 'k' });
    expect(JSON.parse(init.body as string)).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'OBJECT' }, temperature: 0.7 },
    });
  });

  it('joins an answer split across several parts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => geminiReply('{"a":', '1}')));
    expect(await generateJson(request)).toEqual({ a: 1 });
  });

  it('treats an empty answer as an empty object', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ candidates: [] })));
    expect(await generateJson(request)).toEqual({});
  });

  it('throws GeminiAnswerError when the answer is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => geminiReply('not json')));
    await expect(generateJson(request)).rejects.toBeInstanceOf(GeminiAnswerError);
  });

  it('throws a plain error when Gemini returns an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('quota', { status: 429 })));
    const error = await generateJson(request).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(GeminiAnswerError);
    expect((error as Error).message).toBe('Gemini returned 429: quota');
  });
});
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `npx vitest run worker/gemini.test.ts`
Expected: FAIL, because `./gemini` cannot be resolved.

- [ ] **Step 3: Write the Gemini call**

Create `worker/gemini.ts`:

```ts
// Calls Gemini's REST API directly (no SDK: one call is all the app needs) and returns the JSON answer.

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// Gemini answered, but not with JSON.
export class GeminiAnswerError extends Error {}

export interface GeminiRequest {
  apiKey: string;
  model: string;
  prompt: string;
  responseSchema: object;
  temperature: number;
}

interface GenerateContentResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

export async function generateJson({ apiKey, model, prompt, responseSchema, temperature }: GeminiRequest): Promise<unknown> {
  const response = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema, temperature },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini returned ${response.status}: ${await response.text()}`);
  }

  const data = (await response.json()) as GenerateContentResponse;
  const text = (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('');
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new GeminiAnswerError('Gemini sent back text that is not JSON.');
  }
}
```

- [ ] **Step 4: Run the Gemini tests**

Run: `npx vitest run worker/gemini.test.ts`
Expected: 5 tests pass.

- [ ] **Step 5: Write the failing route tests**

In `worker/index.test.ts`, change the two import lines from Vitest and the helpers to:

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
```

```ts
import { postJson, rateLimiter, testEnv } from './test-helpers';
```

Then append to the end of the file:

```ts
describe('POST /api/recommend-outfit', () => {
  const closet = [
    { id: 't1', category: 'top', name: 'Pink Tee', image: 'data:image/png;base64,AAAA' },
    { id: 'b1', category: 'bottom', name: 'Jeans' },
    { id: 's1', category: 'shoes', name: 'Sneakers' },
  ];
  const ask = (body: object, env = testEnv()) => app.request('/api/recommend-outfit', postJson(body), env);
  const geminiSays = (answer: object | string) =>
    vi.fn(async () =>
      Response.json({
        candidates: [{ content: { parts: [{ text: typeof answer === 'string' ? answer : JSON.stringify(answer) }] } }],
      }),
    );

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('needs closet items', async () => {
    const res = await ask({ closet: [], request: 'brunch' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Closet items are required.' });
  });

  it('needs items with an id and a category', async () => {
    const res = await ask({ closet: [{ name: 'mystery' }], request: 'brunch' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Closet items need an id and a category.' });
  });

  it('needs something to style for', async () => {
    const res = await ask({ closet, request: '   ' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Tell Darling what you need help with.' });
  });

  it('explains when no Gemini key is set', async () => {
    const res = await ask({ closet, request: 'brunch' }, testEnv({ GEMINI_API_KEY: undefined }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "Ask Darling isn't set up yet: add GEMINI_API_KEY to .dev.vars (local) or as a Worker secret (production).",
    });
  });

  it('is rate limited', async () => {
    const res = await ask({ closet, request: 'brunch' }, testEnv({ LIMITER: rateLimiter(false) }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Too many requests. Please wait a minute and try again.', retryable: true });
  });

  it('keeps only pieces from the closet and never sends photos to Gemini', async () => {
    const fetchMock = geminiSays({
      mode: 'separates', top: 't1', bottom: 'b1', shoes: 'made-up', accessories: [],
      explanation: 'Cute!', stylingTips: [], limitations: [], missingPieces: [], meetsRequest: true, understood: {},
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await ask({ closet, request: 'brunch' });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { limitations: string[] };
    expect(body).toMatchObject({ top: 't1', bottom: 'b1', shoes: null, meetsRequest: false, selectedItemIds: ['t1', 'b1'] });
    expect(body.limitations).toContain("Darling mentioned a piece that isn't in your closet, so it was left out.");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body as string).not.toContain('data:image');
  });

  it('reports an answer that is not JSON', async () => {
    vi.stubGlobal('fetch', geminiSays('oops'));
    const res = await ask({ closet, request: 'brunch' });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Darling sent back an answer we could not read. Please try again.' });
  });

  it('reports a Gemini failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 500 })));
    const res = await ask({ closet, request: 'brunch' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Darling could not put an outfit together right now. Please try again.' });
  });
});
```

Run: `npm test`
Expected: the new tests FAIL with status 404.

- [ ] **Step 6: Add rate limiting and the route**

In `worker/index.ts`, change the first import line to:

```ts
import { Hono, type MiddlewareHandler } from 'hono';
```

and add these imports after the `./outfitPicker` import:

```ts
import { buildPrompt, cleanCloset, responseSchema, validateRecommendation } from './darling';
import { GeminiAnswerError, generateJson } from './gemini';
```

Add this middleware directly below the `readJson` function:

```ts
// Best effort only: Cloudflare counts per location, and enforcement on the Free plan is unconfirmed.
// Real protection arrives with sign-in in phase 2.
const rateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ip = c.req.header('CF-Connecting-IP') ?? 'unknown';
  const { success } = await c.env.LIMITER.limit({ key: `${c.req.path}:${ip}` });
  if (!success) {
    return c.json({ error: 'Too many requests. Please wait a minute and try again.', retryable: true }, 429);
  }
  await next();
};
```

Add this route directly above `app.notFound(`:

```ts
// Ask Darling: turn the user's own words into an outfit from their saved closet.
app.post('/api/recommend-outfit', rateLimit, async (c) => {
  const { closet, request, occasion, aesthetic, weather, forecast, today, avoid } = await readJson(c.req);

  if (!Array.isArray(closet) || closet.length === 0) {
    return c.json({ error: 'Closet items are required.' }, 400);
  }

  const items = cleanCloset(closet);
  if (items.length === 0) {
    return c.json({ error: 'Closet items need an id and a category.' }, 400);
  }

  const hasRequest = [request, occasion, aesthetic].some((value) => typeof value === 'string' && value.trim());
  if (!hasRequest) {
    return c.json({ error: 'Tell Darling what you need help with.' }, 400);
  }

  if (!c.env.GEMINI_API_KEY) {
    return c.json(
      { error: "Ask Darling isn't set up yet: add GEMINI_API_KEY to .dev.vars (local) or as a Worker secret (production)." },
      503,
    );
  }

  try {
    const answer = await generateJson({
      apiKey: c.env.GEMINI_API_KEY,
      model: c.env.GEMINI_MODEL,
      prompt: buildPrompt({ closet: items, request, occasion, aesthetic, weather, forecast, today, avoid }),
      responseSchema,
      // A little more variety when the user asks to "Try Another".
      temperature: Array.isArray(avoid) && avoid.length > 0 ? 1 : 0.7,
    });
    return c.json(validateRecommendation(answer, items));
  } catch (error) {
    if (error instanceof GeminiAnswerError) {
      return c.json({ error: 'Darling sent back an answer we could not read. Please try again.' }, 502);
    }
    console.error('Gemini API Error:', error);
    return c.json({ error: 'Darling could not put an outfit together right now. Please try again.' }, 500);
  }
});
```

- [ ] **Step 7: Run the tests and type check**

```bash
npm test
npm run typecheck
```

Expected: all tests pass (34), and the type check exits 0.

- [ ] **Step 8: Commit**

```bash
git add worker
git commit -m "$(cat <<'EOF'
Add Ask Darling to the Worker with a direct Gemini REST call

Calls generateContent with fetch instead of @google/genai, and adds a
best-effort per-IP rate limit.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: Background removal with Cloudflare Images

**Files:**
- Create: `worker/backgroundRemoval.ts`, `worker/backgroundRemoval.test.ts`
- Modify: `worker/test-helpers.ts`, `worker/index.ts`, `worker/index.test.ts`

**Interfaces:**
- Consumes: `rateLimit`, `readJson` (Tasks 2 and 4); `testEnv`, `postJson`, `rateLimiter` (Task 1).
- Produces, in `worker/backgroundRemoval.ts`:
  - `export interface RemovalFailure { status: 502 | 503; error: string; retryable: boolean }`
  - `export function isImageDataUrl(value: unknown): value is string`
  - `export function removeBackground(images: ImagesBinding, dataUrl: string): Promise<string>`
  - `export function describeFailure(error: unknown): RemovalFailure`
- Produces, in `worker/test-helpers.ts`:
  - `export interface FakeImagesCall { input: string; inputOptions: unknown; transform: unknown; output: unknown; imageOptions: unknown }`
  - `export function fakeImages(result?: string, failure?: unknown): { binding: ImagesBinding; calls: FakeImagesCall[] }`

- [ ] **Step 1: Add a fake Images binding to the test helpers**

Append to `worker/test-helpers.ts`:

```ts
export interface FakeImagesCall {
  input: string;
  inputOptions: unknown;
  transform: unknown;
  output: unknown;
  imageOptions: unknown;
}

// A stand-in for the Images binding. It records what it was asked to do, then returns
// `result` as the image text, or throws `failure` when one is given.
export function fakeImages(result = 'Q1VUT1VU', failure?: unknown): { binding: ImagesBinding; calls: FakeImagesCall[] } {
  const calls: FakeImagesCall[] = [];
  const binding = {
    input(stream: ReadableStream<Uint8Array>, inputOptions?: unknown) {
      const call: FakeImagesCall = { input: '', inputOptions, transform: undefined, output: undefined, imageOptions: undefined };
      calls.push(call);
      const transformer = {
        transform(transform: unknown) {
          call.transform = transform;
          return transformer;
        },
        async output(output: unknown) {
          call.output = output;
          call.input = await new Response(stream).text();
          if (failure !== undefined) throw failure;
          return {
            image: (imageOptions?: unknown) => {
              call.imageOptions = imageOptions;
              return new Blob([result]).stream();
            },
            contentType: () => 'image/webp',
            response: () => new Response(result),
          };
        },
      };
      return transformer;
    },
  };
  return { binding: binding as unknown as ImagesBinding, calls };
}
```

- [ ] **Step 2: Write the failing module tests**

Create `worker/backgroundRemoval.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { describeFailure, isImageDataUrl, removeBackground } from './backgroundRemoval';
import { fakeImages } from './test-helpers';

describe('isImageDataUrl', () => {
  it('accepts base64 image data URLs only', () => {
    expect(isImageDataUrl('data:image/jpeg;base64,AAAA')).toBe(true);
    expect(isImageDataUrl('data:text/plain;base64,AAAA')).toBe(false);
    expect(isImageDataUrl('data:image/png,rawbytes')).toBe(false);
    expect(isImageDataUrl(42)).toBe(false);
  });
});

describe('removeBackground', () => {
  it('passes the base64 photo to Cloudflare Images and returns a WebP data URL', async () => {
    const { binding, calls } = fakeImages('V0VCUA==');

    const image = await removeBackground(binding, 'data:image/jpeg;base64,SlBFRw==');

    expect(image).toBe('data:image/webp;base64,V0VCUA==');
    expect(calls).toEqual([
      {
        input: 'SlBFRw==',
        inputOptions: { encoding: 'base64' },
        transform: { segment: 'foreground' },
        output: { format: 'image/webp' },
        imageOptions: { encoding: 'base64' },
      },
    ]);
  });
});

describe('describeFailure', () => {
  it('says when the free monthly limit is used up', () => {
    expect(describeFailure(Object.assign(new Error('limit'), { code: 9422 }))).toEqual({
      status: 503,
      error: 'Background removal has reached its free monthly limit. Keep the original photo for now.',
      retryable: false,
    });
  });

  it('lets the user try again after any other failure', () => {
    expect(describeFailure(new Error('boom'))).toEqual({ status: 502, error: 'Background removal failed.', retryable: true });
  });
});
```

- [ ] **Step 3: Run them to make sure they fail**

Run: `npx vitest run worker/backgroundRemoval.test.ts`
Expected: FAIL, because `./backgroundRemoval` cannot be resolved.

- [ ] **Step 4: Write the module**

Create `worker/backgroundRemoval.ts`:

```ts
// Cut the clothing out of a photo with Cloudflare Images (BiRefNet segmentation).
// The binding decodes and encodes base64 itself, so the Worker never loops over the photo's
// bytes and stays well inside the Free plan's 10 ms CPU limit.

const IMAGE_DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,/i;
// Cloudflare Images Free returns this code once the 5,000 monthly transformations are used up.
const MONTHLY_LIMIT_CODE = 9422;

export interface RemovalFailure {
  status: 502 | 503;
  error: string;
  retryable: boolean;
}

export function isImageDataUrl(value: unknown): value is string {
  return typeof value === 'string' && IMAGE_DATA_URL.test(value);
}

// Takes "data:image/...;base64,..." and returns a transparent "data:image/webp;base64,..." cut-out.
export async function removeBackground(images: ImagesBinding, dataUrl: string): Promise<string> {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const result = await images
    .input(new Blob([base64]).stream(), { encoding: 'base64' })
    .transform({ segment: 'foreground' })
    .output({ format: 'image/webp' });
  const cutOut = await new Response(result.image({ encoding: 'base64' })).text();
  return `data:image/webp;base64,${cutOut}`;
}

// Turn an Images error into a message the closet popup can show.
// retryable tells the frontend whether "Try Again" makes sense.
export function describeFailure(error: unknown): RemovalFailure {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === MONTHLY_LIMIT_CODE) {
    return {
      status: 503,
      error: 'Background removal has reached its free monthly limit. Keep the original photo for now.',
      retryable: false,
    };
  }
  return { status: 502, error: 'Background removal failed.', retryable: true };
}
```

- [ ] **Step 5: Run the module tests**

Run: `npx vitest run worker/backgroundRemoval.test.ts`
Expected: 4 tests pass.

- [ ] **Step 6: Write the failing route tests**

In `worker/index.test.ts`, change the helper import to:

```ts
import { fakeImages, postJson, rateLimiter, testEnv } from './test-helpers';
```

Then append to the end of the file:

```ts
describe('POST /api/remove-background', () => {
  const photo = 'data:image/jpeg;base64,SlBFRw==';
  const remove = (body: object, env = testEnv()) => app.request('/api/remove-background', postJson(body), env);

  it('rejects anything that is not an image data URL', async () => {
    const res = await remove({ image: 'hello' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send an image as a data URL.', retryable: false });
  });

  it('returns the cut-out', async () => {
    const res = await remove({ image: photo }, testEnv({ IMAGES: fakeImages('V0VCUA==').binding }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ image: 'data:image/webp;base64,V0VCUA==' });
  });

  it('offers a retry when Cloudflare Images fails', async () => {
    const res = await remove({ image: photo }, testEnv({ IMAGES: fakeImages('', new Error('boom')).binding }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Background removal failed.', retryable: true });
  });

  it('explains when the free monthly limit is used up', async () => {
    const limitError = Object.assign(new Error('limit'), { code: 9422 });
    const res = await remove({ image: photo }, testEnv({ IMAGES: fakeImages('', limitError).binding }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'Background removal has reached its free monthly limit. Keep the original photo for now.',
      retryable: false,
    });
  });

  it('is rate limited', async () => {
    const res = await remove({ image: photo }, testEnv({ LIMITER: rateLimiter(false) }));
    expect(res.status).toBe(429);
  });
});
```

Run: `npm test`
Expected: the new route tests FAIL with status 404.

- [ ] **Step 7: Add the route**

In `worker/index.ts`, add this import after the `./gemini` import:

```ts
import { describeFailure, isImageDataUrl, removeBackground } from './backgroundRemoval';
```

Add this route directly above `app.notFound(`:

```ts
// Remove the background from a clothing photo. The frontend sends it as a data URL.
app.post('/api/remove-background', rateLimit, async (c) => {
  const { image } = await readJson(c.req);

  if (!isImageDataUrl(image)) {
    return c.json({ error: 'Please send an image as a data URL.', retryable: false }, 400);
  }

  try {
    return c.json({ image: await removeBackground(c.env.IMAGES, image) });
  } catch (error) {
    console.error('Cloudflare Images error:', error);
    const failure = describeFailure(error);
    return c.json({ error: failure.error, retryable: failure.retryable }, failure.status);
  }
});
```

- [ ] **Step 8: Run the tests and type check**

```bash
npm test
npm run typecheck
```

Expected: all tests pass (43), and the type check exits 0.

- [ ] **Step 9: Commit**

```bash
git add worker
git commit -m "$(cat <<'EOF'
Replace remove.bg with Cloudflare Images background removal

remove.bg's self-serve API closed on 2026-12-01. The Images binding
segments the foreground and handles base64 itself, keeping the Worker
under the Free plan's CPU limit. Cut-outs are now WebP.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: Forecast and `GET /api/weather`

**Files:**
- Create: `worker/weather.ts`, `worker/weather.test.ts`
- Modify: `worker/index.ts`, `worker/index.test.ts`

**Interfaces:**
- Consumes: `app`, `testEnv` (Task 1).
- Produces, in `worker/weather.ts`:
  - `export type WeatherLabel = 'hot' | 'mild' | 'cold'`
  - `export interface Forecast { date: string; high: number; low: number; rainChance: number; weather: WeatherLabel }`
  - `export class ForecastUnavailableError extends Error`
  - `export function weatherLabel(high: number): WeatherLabel`
  - `export function getForecast(lat: string, lon: string, date?: string): Promise<Forecast>`

- [ ] **Step 1: Write the failing label test**

Create `worker/weather.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { weatherLabel } from './weather';

describe('weatherLabel', () => {
  it('uses 80°F and 60°F as the cut-offs', () => {
    expect(weatherLabel(80)).toBe('hot');
    expect(weatherLabel(79.9)).toBe('mild');
    expect(weatherLabel(60)).toBe('mild');
    expect(weatherLabel(59.9)).toBe('cold');
  });
});
```

Run: `npx vitest run worker/weather.test.ts`
Expected: FAIL, because `./weather` cannot be resolved.

- [ ] **Step 2: Write the weather module**

Create `worker/weather.ts`:

```ts
// The day's forecast from Open-Meteo (no key needed), plus the word the outfit picker understands.

export type WeatherLabel = 'hot' | 'mild' | 'cold';

export interface Forecast {
  date: string;
  high: number;
  low: number;
  rainChance: number;
  weather: WeatherLabel;
}

// Open-Meteo had no forecast for that request (usually a date more than about two weeks out).
export class ForecastUnavailableError extends Error {}

interface OpenMeteoDaily {
  daily: {
    time: string[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: number[];
  };
}

// Turn the high temperature (°F) into a word the outfit picker understands.
export function weatherLabel(high: number): WeatherLabel {
  if (high >= 80) return 'hot';
  if (high >= 60) return 'mild';
  return 'cold';
}

// date is optional, like "2026-10-24". No date means today.
export async function getForecast(lat: string, lon: string, date?: string): Promise<Forecast> {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', lat);
  url.searchParams.set('longitude', lon);
  url.searchParams.set('daily', 'temperature_2m_max,temperature_2m_min,precipitation_probability_max');
  url.searchParams.set('temperature_unit', 'fahrenheit');
  url.searchParams.set('timezone', 'auto');
  if (date) {
    url.searchParams.set('start_date', date);
    url.searchParams.set('end_date', date);
  } else {
    url.searchParams.set('forecast_days', '1');
  }

  const response = await fetch(url);
  if (!response.ok) {
    console.error('Open-Meteo error:', response.status, await response.text());
    throw new ForecastUnavailableError();
  }

  const { daily } = (await response.json()) as OpenMeteoDaily;
  const high = daily.temperature_2m_max[0];
  return {
    date: daily.time[0],
    high,
    low: daily.temperature_2m_min[0],
    rainChance: daily.precipitation_probability_max[0],
    weather: weatherLabel(high),
  };
}
```

Run: `npx vitest run worker/weather.test.ts`
Expected: 1 test passes.

- [ ] **Step 3: Write the failing route tests**

Append to the end of `worker/index.test.ts`:

```ts
describe('GET /api/weather', () => {
  const openMeteo = (high: number) =>
    Response.json({
      daily: {
        time: ['2026-12-24'],
        temperature_2m_max: [high],
        temperature_2m_min: [50],
        precipitation_probability_max: [30],
      },
    });
  const requestedUrl = (fetchMock: ReturnType<typeof vi.fn>) =>
    new URL(String((fetchMock.mock.calls[0] as unknown as [URL])[0]));

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('needs a location', async () => {
    const res = await app.request('/api/weather?lat=40.7', {}, testEnv());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send lat and lon.' });
  });

  it('returns the forecast for the requested day', async () => {
    const fetchMock = vi.fn(async () => openMeteo(72));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.request('/api/weather?lat=40.71&lon=-74.01&date=2026-12-24', {}, testEnv());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ date: '2026-12-24', high: 72, low: 50, rainChance: 30, weather: 'mild' });
    const url = requestedUrl(fetchMock);
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: '40.71',
      longitude: '-74.01',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      temperature_unit: 'fahrenheit',
      timezone: 'auto',
      start_date: '2026-12-24',
      end_date: '2026-12-24',
    });
  });

  it('asks for today when no date is given', async () => {
    const fetchMock = vi.fn(async () => openMeteo(85));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.request('/api/weather?lat=1&lon=2', {}, testEnv());

    expect(((await res.json()) as { weather: string }).weather).toBe('hot');
    const url = requestedUrl(fetchMock);
    expect(url.searchParams.get('forecast_days')).toBe('1');
    expect(url.searchParams.has('start_date')).toBe(false);
  });

  it('explains when Open-Meteo has no forecast', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('out of range', { status: 400 })));
    const res = await app.request('/api/weather?lat=1&lon=2&date=2027-06-01', {}, testEnv());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' });
  });
});
```

Run: `npm test`
Expected: the new route tests FAIL with status 404.

- [ ] **Step 4: Add the route**

In `worker/index.ts`, add this import after the `./backgroundRemoval` import:

```ts
import { ForecastUnavailableError, getForecast } from './weather';
```

Add this route directly above `app.notFound(`:

```ts
// The weather for a place and date, labelled "hot", "mild" or "cold".
app.get('/api/weather', async (c) => {
  const lat = c.req.query('lat');
  const lon = c.req.query('lon');

  if (!lat || !lon) {
    return c.json({ error: 'Please send lat and lon.' }, 400);
  }

  try {
    return c.json(await getForecast(lat, lon, c.req.query('date')));
  } catch (error) {
    if (error instanceof ForecastUnavailableError) {
      return c.json({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' }, 502);
    }
    console.error(error);
    return c.json({ error: 'Something went wrong getting the weather.' }, 500);
  }
});
```

- [ ] **Step 5: Run the tests and type check**

```bash
npm test
npm run typecheck
```

Expected: all tests pass (48), and the type check exits 0.

- [ ] **Step 6: Commit**

```bash
git add worker
git commit -m "$(cat <<'EOF'
Port the forecast endpoint to the Worker

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: Point the app at the Worker and remove the Express server

**Files:**
- Modify: `src/api/config.js`, `src/api/removeBackground.js`, `src/pages/MyCloset.jsx`, `eslint.config.js`
- Delete: `server/`

**Interfaces:**
- Consumes: every `/api/*` route from Tasks 1–6.

- [ ] **Step 1: Call the API on the same origin**

Replace the whole of `src/api/config.js` with:

```js
// The same Cloudflare Worker serves the app and the API, so requests use relative paths
// like `/api/outfit` in development and production alike.
export const API_URL = '';
```

- [ ] **Step 2: Accept WebP cut-outs**

In `src/api/removeBackground.js`, make these three replacements.

1. Replace the comment line:

   ```js
   // This copy only goes to the server; the transparent PNG that comes back is what gets saved.
   ```

   with:

   ```js
   // This copy only goes to the server; the transparent cut-out that comes back is what gets saved.
   ```

2. Replace:

   ```js
   // Send a clothing photo to /api/remove-background and get back a transparent PNG data URL.
   ```

   with:

   ```js
   // Send a clothing photo to /api/remove-background and get back a transparent WebP data URL.
   ```

3. Replace:

   ```js
   if (!response.ok || typeof data.image !== 'string' || !data.image.startsWith('data:image/png')) {
   ```

   with:

   ```js
   if (!response.ok || typeof data.image !== 'string' || !/^data:image\/(png|webp);base64,/.test(data.image)) {
   ```

- [ ] **Step 3: Accept normal iPhone photos**

In `src/pages/MyCloset.jsx`, replace:

```js
  if (file.size > 5 * 1024 * 1024) {
    setUploadError('Please choose an image under 5 MB.')
```

with:

```js
  // Phone photos are shrunk before upload, so only truly huge files are turned away.
  if (file.size > 20 * 1024 * 1024) {
    setUploadError('Please choose an image under 20 MB.')
```

- [ ] **Step 4: Delete the Express server**

`server/` has no `.env` or `node_modules` (checked on 2026-12-20), so it can be deleted outright:

```bash
git rm -r -q server
ls server 2>/dev/null || echo "server/ is gone"
```

Expected: `server/ is gone`.

Then, in `eslint.config.js`, take `'server'` back out of the ignore list (Task 1 added it only while `server/` existed):

```js
  globalIgnores(['dist', '.wrangler', 'worker']),
```

- [ ] **Step 5: Run every automated check**

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

Expected: 48 tests pass; the type check and lint exit 0; the build succeeds.

- [ ] **Step 6: Try the app locally (the user does this step)**

One-time setup:

```bash
cp .dev.vars.example .dev.vars   # then paste a free-tier Gemini key after GEMINI_API_KEY=
npx wrangler login               # opens a browser; needed because dev uses the real Cloudflare Images
```

Then run `npm run dev`, open http://localhost:5173, and check:
1. **My Closet:** add a photo. "Removing background..." appears, then a transparent cut-out. Save it.
2. **Style Me!:** after adding a top, a bottom and shoes, it shuffles an outfit.
3. **Ask Darling:** answers with pieces from your closet.
4. **Use forecast:** shows the high, low and chance of rain.

If background removal returns 502 and the terminal mentions Images not being enabled, open the Cloudflare dashboard, go to **Images**, and turn on the free plan. Then try again.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "$(cat <<'EOF'
Serve the app and API from one Worker and remove the Express server

The app now calls /api on its own origin, accepts WebP cut-outs, and
allows photos up to 20 MB, since they are shrunk before upload.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: README and first deployment

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: the scripts and config from Task 1.

- [ ] **Step 1: Update the feature note on background removal**

In `README.md`, replace:

```markdown
- **Background removal** (via remove.bg) turns each photo into a clean cut-out. If removal fails or isn't set up, you can try again or keep the original photo.
```

with:

```markdown
- **Background removal** (via Cloudflare Images) turns each photo into a clean cut-out. If removal fails, you can try again or keep the original photo.
```

- [ ] **Step 2: Replace the Tech stack and Deployment sections**

Replace everything from the line `## ✦ Tech stack` up to (not including) the `---` line before `## ✦ Getting started` with:

````markdown
## ✦ Tech stack

| | |
|---|---|
| **Frontend** | React 19, Vite, JavaScript, CSS |
| **On-device storage** | IndexedDB (via `idb-keyval`) |
| **PWA** | `vite-plugin-pwa` (web app manifest + auto-updating service worker) |
| **Backend** | Cloudflare Workers, Hono, TypeScript |
| **AI stylist** | Google Gemini (REST API) |
| **Background removal** | Cloudflare Images (`segment: "foreground"`) |
| **Weather** | Open-Meteo forecast API + browser Geolocation |
| **Hosting** | Cloudflare Workers: one Worker serves the app and the API |
| **Tests** | Vitest |

### Deployment

One Cloudflare Worker, `outfit-darling`, serves the React build as static assets and answers `/api/*`. Cloudflare builds and deploys it from GitHub on every push to `main` (build command `npm run build`, deploy command `npx wrangler deploy`).
````

- [ ] **Step 3: Replace the Getting started section**

Replace everything from the line `## ✦ Getting started` up to (not including) the `---` line before `## ✦ Contributors` with:

````markdown
## ✦ Getting started

### What you'll need
- **Node.js** 22.19 or later
- **npm**
- A free **Cloudflare account**: background removal uses the real Cloudflare Images, even in development
- Optional: a free-tier **Google Gemini API key** for Ask Darling

Weather forecasts use Open-Meteo, which needs no key. Without a Gemini key the rest of the app still works, and Ask Darling shows a setup message.

### 1. Clone and install

```bash
git clone https://github.com/chrisguzman77/fitting-room.git
cd fitting-room
npm install
```

### 2. Add your keys and sign in to Cloudflare

```bash
cp .dev.vars.example .dev.vars   # then paste your Gemini key after GEMINI_API_KEY=
npx wrangler login
```

### 3. Run it

```bash
npm run dev   # http://localhost:5173 — the app and the API together
```

### Settings

| Setting | Where | What it does |
|---|---|---|
| `GEMINI_API_KEY` | `.dev.vars` locally; `npx wrangler secret put GEMINI_API_KEY` in production | Your Google Gemini API key, for Ask Darling. |
| `GEMINI_MODEL` | `vars` in `wrangler.jsonc` | Which Gemini model Ask Darling uses. |

> 🔒 Keep secrets in `.dev.vars` (Git ignores it) or in Worker secrets. Never put them in `wrangler.jsonc` or the React code.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Run the app and the API locally |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally in the Workers runtime |
| `npm run deploy` | Build and deploy to Cloudflare from your machine |
| `npm test` | Run the Worker tests |
| `npm run typecheck` | Type-check the Worker |
| `npm run lint` | Run ESLint on the app |

````

- [ ] **Step 4: Check the README and commit**

Run: `grep -n -e "remove.bg" -e "Railway" -e "server/" -e "VITE_API_URL" -e "CORS_ORIGINS" README.md`
Expected: matches only in the top "Visit Our App" link, which Step 6 updates.

```bash
git add README.md
git commit -m "$(cat <<'EOF'
Update the README for the Cloudflare Worker setup

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 5: First deployment (the user does this step)**

1. In Google AI Studio, create an API key on the free tier, with no billing attached.
2. Deploy from the branch: `npm run deploy`. Wrangler prints the address, `https://outfit-darling.<your-subdomain>.workers.dev`.
3. Store the Gemini key: `npx wrangler secret put GEMINI_API_KEY`, then paste the key.
4. Connect the GitHub repo for automatic deploys:
   - In the Cloudflare dashboard, go to **Workers & Pages → outfit-darling → Settings → Builds → Connect**.
   - Choose `chrisguzman77/fitting-room`, branch `main`.
   - Set the build command to `npm run build` and the deploy command to `npx wrangler deploy`.
   - Deploys start once this branch is merged into `main`.

- [ ] **Step 6: Point the README at the new address**

In `README.md`, replace `https://outfit-darling-web-production.up.railway.app/` in the "Visit Our App" link with the address from Step 5, then commit:

```bash
git add README.md
git commit -m "$(cat <<'EOF'
Link the README to the Cloudflare deployment

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 7: Check it on the phone and the dashboard (the user does this step)**

1. **On the iPhone, in Safari:** open the address and repeat the four checks from Task 7, Step 6. Compare a few cut-outs with the original photos.
2. **Offline:** tap **Share → Add to Home Screen**, open the icon, then turn on Airplane Mode and reopen it. The closet still shows, because the data is on the phone in phase 1.
3. **CPU time:** in the Cloudflare dashboard, open **Workers & Pages → outfit-darling → Observability**. Check that requests to `/api/remove-background` use under 10 ms of CPU time.
