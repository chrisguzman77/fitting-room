# Sign in with Face ID (passkeys) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anyone can create an Outfit Darling account and sign in with Face ID (a passkey), and every `/api` route except sign-in and the health check needs a signed-in user.

**Architecture:**
- A Cloudflare D1 database (binding `DB`) holds four tables: users, passkeys, sessions and one-time challenges.
- In the Hono Worker:
  - `worker/sessions.ts` owns the session cookie and the `requireUser` middleware.
  - `worker/auth.ts` owns the passkey routes plus `/api/me`, using `@simplewebauthn/server`.
- The React app:
  - asks `GET /api/me` on open;
  - shows a welcome window when signed out;
  - creates and uses passkeys with `@simplewebauthn/browser`;
  - adds an account button with Sign out and Delete my account.

**Tech Stack:** Cloudflare Workers + Hono 5 + D1, `@simplewebauthn/server` 14, `@simplewebauthn/browser` 14, React 19, Vitest 5 (Node), Node's built-in `node:sqlite` for a test D1, and headless Chrome's WebAuthn virtual authenticator for the end-to-end check.

**Spec:** `docs/superpowers/specs/2026-12-20-passkey-sign-in-design.md`

## Global Constraints

- **Branch:** `passkey-sign-in` (off `dev`).
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push.
- **Cloudflare commands:** the only one allowed is `npx wrangler d1 create outfit-darling`, once, in Task 1; the user approved it. Never run `wrangler deploy`, `wrangler login`, `wrangler secret`, `--remote` migrations or `npm run deploy`.
- **Don't touch** the untracked `.agentmaster/` folder or `src/CameraUpload.jsx`.
- **D1:** database `outfit-darling`, binding `DB`, migrations in `migrations/`.
- **Session:**
  - cookie `session`, `HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`, plus `Secure` when the request is https;
  - the cookie holds a random token, and D1 stores only its hex SHA-256;
  - the session lasts 365 days, pushed forward at most once a day.
- **Challenges** expire after 5 minutes and work once. The app refetches them every 4 minutes while the welcome window shows, and after any failed attempt.
- **Names** are 1 to 40 characters after trimming.
- **Exact wording, used verbatim:**
  - `Please sign in.`
  - `That took too long. Please try again.`
  - `Face ID sign-in didn't work. Please try again.`
  - `Please enter a name (up to 40 characters).`
  - `This passkey's account no longer exists.`
  - `Face ID was cancelled.`
  - `Welcome to Outfit Darling`
  - `What should Darling call you?`
  - `Create my account`
  - `Create account`
  - `Sign in with Face ID`
  - `Your account`
  - `Sign out`
  - `Delete my account`
  - `Delete your account? This can't be undone.`
  - `Delete`
  - `Cancel`
- **Code style:**
  - `worker/*.ts` and `src/api/*.js`: semicolons.
  - `src/App.jsx` and `src/components/*.jsx`: no semicolons.
  - `src/pages/StyleMe.jsx`: CRLF line endings and semicolons. Edit it only with the Node script in Task 4, which keeps the CRLF.
- **Pronouns:** comments never use "she" or "he" for the user; write "the person" or "they".
- **Every task ends with all of these passing:** `npm test`, `npm run lint`, `npm run typecheck` and `npm run build`.

## File map

| File | Task | Responsibility |
|---|---|---|
| `migrations/0001_accounts.sql` | 1 | The four account tables |
| `worker/test-d1.ts` | 1 | D1 stand-in for tests, on `node:sqlite`; runs the real migrations |
| `worker/test-d1.test.ts` | 1 | Proves the stand-in behaves like D1 where it matters |
| `wrangler.jsonc`, `package.json`, `tsconfig.json`, `README.md` | 1 | D1 binding, scripts that apply migrations, setup docs |
| `worker/readJson.ts` | 2 | `readJson` moved out of `index.ts` so `auth.ts` can share it |
| `worker/sessions.ts` | 2 | Session cookie, `startSession`, `endSession`, `requireUser` |
| `worker/auth.ts` | 2, 3 | `/api/auth/*` passkey routes, logout, `GET`/`DELETE /api/me` |
| `worker/index.ts` | 1, 2, 3 | Bindings, wiring, per-account rate-limit keys |
| `worker/test-helpers.ts` | 1, 2 | Test env with a D1 stand-in and one signed-in user |
| `worker/sessions.test.ts`, `worker/auth.test.ts` | 2, 3 | Route tests |
| `src/api/config.js` | 4 | `apiFetch` and `onSignedOut` |
| `src/api/auth.js` | 4 | The app's sign-in calls |
| `src/components/WelcomeScreen.jsx` + `.css` | 5 | Signed-out welcome window |
| `src/components/AccountMenu.jsx` + `.css` | 5 | Header account button and its window |
| `src/App.jsx`, `src/App.css` | 5 | Sign-in state, welcome or app |

---

### Task 1: D1 database, migration and the test stand-in

**Files:**
- Create: `migrations/0001_accounts.sql`
- Create: `worker/test-d1.ts`
- Create: `worker/test-d1.test.ts`
- Modify: `wrangler.jsonc`, `package.json` (scripts), `tsconfig.json`, `worker/index.ts` (Bindings), `worker/test-helpers.ts` (`testEnv` gets `DB`), `README.md`

**Interfaces:**
- Produces:
  - `createTestDb(): TestDb`, where `TestDb = D1Database & { sqlite: DatabaseSync }`. Rows come back like D1's, with BLOBs as `number[]`.
  - `Bindings.DB: D1Database`.
  - `testEnv()` now includes `DB: createTestDb()`.

- [ ] **Step 1: Create the database on Cloudflare (approved by the user)**

Run: `npx wrangler d1 create outfit-darling`
Expected: a success message with a `database_id` (a UUID). It's an id, not a secret. Note it for Step 6.

- [ ] **Step 2: Write the migration**

Create `migrations/0001_accounts.sql`:

```sql
-- Accounts that sign in with Face ID (passkeys). Times are milliseconds since 1970.
-- D1 enforces foreign keys, so deleting a user deletes their passkeys and sessions.

CREATE TABLE users (
  id TEXT PRIMARY KEY,            -- 16 random bytes, base64url; also the passkey's user handle
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,            -- the credential id, base64url
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,                -- JSON array, or NULL
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user_id ON passkeys(user_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,    -- hex SHA-256 of the cookie's token
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_user_id ON sessions(user_id);

CREATE TABLE challenges (
  challenge TEXT PRIMARY KEY,     -- base64url, as sent to the browser
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login')),
  user_id TEXT,                   -- register only: the id the new account will get
  expires_at INTEGER NOT NULL
);
```

- [ ] **Step 3: Write the failing tests for the stand-in**

Create `worker/test-d1.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { createTestDb } from './test-d1';

const addUser = (db: ReturnType<typeof createTestDb>, id: string) =>
  db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(id, id, 1).run();

describe('the D1 stand-in', () => {
  it('creates the account tables from the real migrations', async () => {
    const db = createTestDb();
    const { results } = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual(['challenges', 'passkeys', 'sessions', 'users']);
  });

  it('returns BLOB columns as arrays of numbers, like D1', async () => {
    const db = createTestDb();
    await addUser(db, 'u1');
    await db
      .prepare('INSERT INTO passkeys (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('p1', 'u1', new Uint8Array([1, 2, 3]), 0, null, 1)
      .run();
    expect(await db.prepare('SELECT public_key FROM passkeys').first('public_key')).toEqual([1, 2, 3]);
  });

  it('returns null from first() when there is no row', async () => {
    expect(await createTestDb().prepare('SELECT id FROM users').first()).toBeNull();
  });

  it('runs DELETE … RETURNING', async () => {
    const db = createTestDb();
    await db
      .prepare('INSERT INTO challenges (challenge, purpose, user_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind('c1', 'login', null, 5)
      .run();
    const row = await db.prepare('DELETE FROM challenges WHERE challenge = ? RETURNING expires_at').bind('c1').first();
    expect(row).toEqual({ expires_at: 5 });
    expect(await db.prepare('SELECT count(*) AS n FROM challenges').first('n')).toBe(0);
  });

  it("deletes a user's passkeys and sessions with the user", async () => {
    const db = createTestDb();
    await addUser(db, 'u1');
    await db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, created_at) VALUES ('p1', 'u1', x'01', 0, 1)").run();
    await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ('h1', 'u1', 9, 1)").run();
    await db.prepare("DELETE FROM users WHERE id = 'u1'").run();
    expect(await db.prepare('SELECT count(*) AS n FROM passkeys').first('n')).toBe(0);
    expect(await db.prepare('SELECT count(*) AS n FROM sessions').first('n')).toBe(0);
  });

  it('refuses an unknown challenge purpose', async () => {
    const db = createTestDb();
    await expect(
      db.prepare("INSERT INTO challenges (challenge, purpose, expires_at) VALUES ('c', 'other', 1)").run(),
    ).rejects.toThrow();
  });

  it('rolls a whole batch back when one statement fails', async () => {
    const db = createTestDb();
    const insert = db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)');
    await expect(db.batch([insert.bind('u1', 'Ana', 1), insert.bind('u1', 'Again', 2)])).rejects.toThrow();
    expect(await db.prepare('SELECT count(*) AS n FROM users').first('n')).toBe(0);
  });
});
```

- [ ] **Step 4: Run the tests to see them fail**

Run: `npx vitest run worker/test-d1.test.ts`
Expected: FAIL, because `./test-d1` doesn't exist.

- [ ] **Step 5: Write the stand-in**

Create `worker/test-d1.ts`:

```ts
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

// A stand-in for Cloudflare D1 in Node tests, built on Node's own SQLite. It runs the real
// migration files and covers the parts of D1 the Worker uses: prepare().bind() with first(),
// all() and run(), and batch().

const MIGRATIONS = new URL('../migrations/', import.meta.url);

// D1 hands back BLOB columns as plain arrays of numbers, so the stand-in does the same.
function asD1Row(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([column, value]) => [column, value instanceof Uint8Array ? [...value] : value]),
  );
}

class TestStatement {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...params: unknown[]): TestStatement {
    return new TestStatement(this.sqlite, this.sql, params as SQLInputValue[]);
  }

  // Run the statement and return every row it gives back, RETURNING rows included.
  rows(): Record<string, unknown>[] {
    return this.sqlite
      .prepare(this.sql)
      .all(...this.params)
      .map((row) => asD1Row(row as Record<string, unknown>));
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.rows()[0];
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }

  async all<T = Record<string, unknown>>() {
    return { results: this.rows() as T[], success: true, meta: {} };
  }

  async run() {
    const { changes } = this.sqlite.prepare(this.sql).run(...this.params);
    return { results: [], success: true, meta: { changes: Number(changes) } };
  }
}

export type TestDb = D1Database & { sqlite: DatabaseSync };

export function createTestDb(): TestDb {
  const sqlite = new DatabaseSync(':memory:');
  // D1 always enforces foreign keys.
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }

  const db = {
    sqlite,
    prepare: (sql: string) => new TestStatement(sqlite, sql),
    // Like D1, a batch is one transaction: if any statement fails, none of them count.
    async batch(statements: TestStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((statement) => ({ results: statement.rows(), success: true, meta: {} }));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return db as unknown as TestDb;
}
```

- [ ] **Step 6: Wire up the binding, scripts and type-check settings**

In `wrangler.jsonc`, add this after the `"ratelimits"` entry. Put the real id from Step 1 in place of `PASTE-ID-FROM-STEP-1`:

```jsonc
  // Accounts, passkeys and sign-in sessions. The tables come from migrations/, applied by
  // `npm run dev` (a local copy) and `npm run deploy` (on Cloudflare).
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "outfit-darling",
      "database_id": "PASTE-ID-FROM-STEP-1",
      "migrations_dir": "migrations"
    }
  ],
```

In `package.json`, replace the `dev` and `deploy` scripts:

```json
    "dev": "wrangler d1 migrations apply outfit-darling --local --config wrangler.jsonc && vite",
```

```json
    "deploy": "vite build && wrangler d1 migrations apply outfit-darling --remote --config wrangler.jsonc && wrangler deploy",
```

`--config wrangler.jsonc` makes wrangler read the project's config, not the copy `vite build` writes to `dist/`.

In `tsconfig.json`, exclude the Node-only test helpers. `tsc` only knows Workers types, and the helpers import `node:sqlite`:

```json
  "exclude": ["worker/**/*.test.ts", "worker/test-*.ts"]
```

In `worker/index.ts`, add `DB` to `Bindings`, after `LIMITER: RateLimit;`:

```ts
  // Accounts, passkeys and sign-in sessions (tables in migrations/).
  DB: D1Database;
```

In `worker/test-helpers.ts`:
- add `import { createTestDb } from './test-d1';` below the existing import;
- add `DB: createTestDb(),` to the object `testEnv` returns, after `GEMINI_MODEL: 'gemini-test',`.

- [ ] **Step 7: Run the tests and the local migration**

Run: `npx vitest run worker/test-d1.test.ts`
Expected: PASS (7 tests).

Run: `npx wrangler d1 migrations apply outfit-darling --local --config wrangler.jsonc`
Expected: `0001_accounts.sql` is applied to the local database. This is local only; nothing changes on Cloudflare.

Run: `npx wrangler d1 execute outfit-darling --local --config wrangler.jsonc --command "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"`
Expected: `challenges`, `d1_migrations`, `passkeys`, `sessions`, `users`.

- [ ] **Step 8: Update the README**

In `README.md`, the Tech stack table: add a row after the `**On-device storage**` row:

```markdown
| **Accounts** | Face ID sign-in with passkeys (SimpleWebAuthn), stored in Cloudflare D1 |
```

In "### Deployment", replace the paragraph's last sentence, and the numbered "First deploy" steps, with:

```markdown
One Cloudflare Worker, `outfit-darling`, serves the React build as static assets and answers `/api/*`. It lives at **https://outfitdarling.com** only. The domain is registered with Cloudflare on the same account, and the `workers.dev` address is turned off (`routes` and `workers_dev` in `wrangler.jsonc`). Accounts, passkeys and sign-in sessions live in a Cloudflare D1 database, `outfit-darling`. Once Workers Builds is connected (step 4 below), every push to `main` is built and deployed automatically.

First deploy:

1. Run `npx wrangler login`, then `npx wrangler d1 create outfit-darling`, and put the `database_id` it prints into `wrangler.jsonc`. This is already done for outfitdarling.com.
2. Run `npm run deploy`. It builds the app, adds any new database tables on Cloudflare (asking you to confirm them), and deploys. Deploying connects `outfitdarling.com` and sets up its HTTPS certificate, which can take a few minutes the first time.
3. Run `npx wrangler secret put GEMINI_API_KEY` and paste the key.
4. In the Cloudflare dashboard, open the Worker, go to Settings → Builds, and connect the GitHub repo with branch `main`, build command `npm run build` and deploy command `npx wrangler d1 migrations apply outfit-darling --remote --config wrangler.jsonc && npx wrangler deploy`.
```

In "### 3. Run it", replace the code block and add a note under it:

````markdown
```bash
npm run dev   # http://localhost:5173 — sets up the local database, then runs the app and the API together
```

Face ID sign-in needs `localhost` or https. On a phone, use https://outfitdarling.com: a Wi-Fi address such as http://192.168.1.99:5173 opens the app but can't sign in.
````

In the Scripts table, replace the `npm run dev` and `npm run deploy` rows:

```markdown
| `npm run dev` | Set up the local database, then run the app and the API locally |
```

```markdown
| `npm run deploy` | Build, add any new database tables on Cloudflare, and deploy from your machine |
```

- [ ] **Step 9: Run every check**

Run: `npm test && npm run lint && npm run typecheck && npm run build`
Expected: all pass. The test count goes up by 7.

- [ ] **Step 10: Commit**

```bash
git add migrations/0001_accounts.sql worker/test-d1.ts worker/test-d1.test.ts wrangler.jsonc package.json tsconfig.json worker/index.ts worker/test-helpers.ts README.md
git commit -m "Add the D1 accounts database, its migration and a test stand-in

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Sessions, requiring sign-in, sign-out and `/api/me`

**Files:**
- Create: `worker/readJson.ts`, `worker/sessions.ts`, `worker/auth.ts`, `worker/sessions.test.ts`
- Modify: `worker/index.ts`, `worker/test-helpers.ts`, `worker/index.test.ts`

**Interfaces:**
- Consumes: `createTestDb`, `TestDb` (Task 1).
- Produces:
  - `sessions.ts`:
    - `interface SessionUser { id: string; name: string }`;
    - `SESSION_DAYS = 365`;
    - `startSession(c, userId): Promise<void>`;
    - `endSession(c): Promise<void>`;
    - `clearSessionCookie(c): void`;
    - `requireUser: MiddlewareHandler<AppEnv>`, which sets `c.get('user')`.
  - `readJson.ts`: `readJson(req)`, unchanged from `index.ts`.
  - `auth.ts`: a default-export Hono app mounted at `/api`. This task gives it `POST /auth/logout`, `GET /me` and `DELETE /me`; Task 3 adds the passkey routes.
  - `AppEnv` becomes `{ Bindings: Bindings; Variables: { user?: SessionUser } }`.
  - `test-helpers.ts`: `TEST_USER`, `TEST_SESSION_TOKEN`, `SIGNED_IN` (a headers object), `addSignedInUser(db, user?, token?, expiresAt?)` and `type TestEnv`. `postJson` sends the `SIGNED_IN` cookie.

- [ ] **Step 1: Give the test env a signed-in user**

Replace `worker/test-helpers.ts` from its first line through the end of `postJson` with the block below. Keep `FakeImagesCall` and `fakeImages` below it unchanged.

```ts
import { createHash } from 'node:crypto';
import type { Bindings } from './index';
import { createTestDb, type TestDb } from './test-d1';

// Fake Cloudflare bindings so tests can call the Hono app directly in Node.

// Every test env starts with one signed-in user. Requests send SIGNED_IN to act as them.
export const TEST_USER = { id: 'user-test', name: 'Test' };
export const TEST_SESSION_TOKEN = 'test-session-token';
export const SIGNED_IN = { Cookie: `session=${TEST_SESSION_TOKEN}` };
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export type TestEnv = Bindings & { DB: TestDb };

// Save a user with a session whose cookie value is `token`.
export function addSignedInUser(
  db: TestDb,
  user: { id: string; name: string } = TEST_USER,
  token = TEST_SESSION_TOKEN,
  expiresAt = Date.now() + YEAR_MS,
): void {
  db.sqlite.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').run(user.id, user.name, Date.now());
  db.sqlite
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(createHash('sha256').update(token).digest('hex'), user.id, expiresAt, Date.now());
}

// Also records the key of every limit() call, so tests can check what the Worker rate limits by.
export function rateLimiter(success: boolean): RateLimit & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    limit: async (options) => {
      keys.push(options.key);
      return { success };
    },
  };
}

export function testEnv(overrides: Partial<Bindings> = {}): TestEnv {
  const DB = createTestDb();
  addSignedInUser(DB);
  return {
    IMAGES: {} as ImagesBinding,
    LIMITER: rateLimiter(true),
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-test',
    DB,
    ...overrides,
  } as TestEnv;
}

export function postJson(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...SIGNED_IN },
    body: JSON.stringify(body),
  };
}
```

- [ ] **Step 2: Write the failing tests**

Create `worker/sessions.test.ts`:

```ts
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import { addSignedInUser, SIGNED_IN, TEST_USER, testEnv, type TestEnv } from './test-helpers';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20, 12);
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const rows = (env: TestEnv, sql: string) => env.DB.sqlite.prepare(sql).all();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('requiring sign-in', () => {
  const locked: [string, string][] = [
    ['GET', '/api/me'],
    ['DELETE', '/api/me'],
    ['POST', '/api/outfit'],
    ['POST', '/api/recommend-outfit'],
    ['POST', '/api/remove-background'],
    ['GET', '/api/weather?lat=1&lon=2'],
    ['GET', '/api/nope'],
  ];

  it.each(locked)('%s %s answers 401 without a session', async (method, path) => {
    const res = await app.request(path, { method }, testEnv());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Please sign in.' });
  });

  it('refuses an unknown session token', async () => {
    const res = await app.request('/api/me', { headers: { Cookie: 'session=not-a-session' } }, testEnv());
    expect(res.status).toBe(401);
  });

  it('refuses an expired session', async () => {
    const env = testEnv();
    addSignedInUser(env.DB, { id: 'user-old', name: 'Old' }, 'old-token', NOW - 1);
    const res = await app.request('/api/me', { headers: { Cookie: 'session=old-token' } }, env);
    expect(res.status).toBe(401);
  });

  it('keeps the health check and the sign-in routes open', async () => {
    const env = testEnv();
    expect((await app.request('/api/health', {}, env)).status).toBe(200);
    expect((await app.request('/api/auth/logout', { method: 'POST' }, env)).status).toBe(200);
  });
});

describe('GET /api/me', () => {
  it('returns the signed-in user', async () => {
    const res = await app.request('/api/me', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: TEST_USER });
  });

  it('moves the expiry a year ahead when the session was renewed more than a day ago', async () => {
    const env = testEnv();
    addSignedInUser(env.DB, { id: 'user-2', name: 'Bea' }, 'bea-token', NOW + 300 * DAY);

    const res = await app.request('/api/me', { headers: { Cookie: 'session=bea-token' } }, env);

    expect(res.status).toBe(200);
    expect(rows(env, "SELECT expires_at FROM sessions WHERE user_id = 'user-2'")).toEqual([{ expires_at: NOW + 365 * DAY }]);
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('session=bea-token');
    expect(cookie).toContain('Max-Age=31536000');
  });

  it('leaves a session renewed less than a day ago alone', async () => {
    const env = testEnv();
    const expiresAt = NOW + 365 * DAY - 60 * 60 * 1000;
    addSignedInUser(env.DB, { id: 'user-2', name: 'Bea' }, 'bea-token', expiresAt);

    const res = await app.request('/api/me', { headers: { Cookie: 'session=bea-token' } }, env);

    expect(rows(env, "SELECT expires_at FROM sessions WHERE user_id = 'user-2'")).toEqual([{ expires_at: expiresAt }]);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });
});

describe('POST /api/auth/logout', () => {
  it('deletes this session and clears the cookie', async () => {
    const env = testEnv();

    const res = await app.request('/api/auth/logout', { method: 'POST', headers: SIGNED_IN }, env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ signedOut: true });
    expect(rows(env, 'SELECT * FROM sessions')).toEqual([]);
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toMatch(/^session=;/);
    expect(cookie).toContain('Max-Age=0');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Secure');
    expect((await app.request('/api/me', { headers: SIGNED_IN }, env)).status).toBe(401);
  });

  it('marks the cleared cookie Secure on https', async () => {
    const res = await app.request('https://outfitdarling.com/api/auth/logout', { method: 'POST' }, testEnv());
    expect(res.headers.get('Set-Cookie')).toContain('Secure');
  });

  it('works when already signed out, and leaves other sessions alone', async () => {
    const env = testEnv();
    const res = await app.request('/api/auth/logout', { method: 'POST' }, env);
    expect(res.status).toBe(200);
    expect(rows(env, 'SELECT token_hash FROM sessions')).toEqual([{ token_hash: hash('test-session-token') }]);
  });
});

describe('DELETE /api/me', () => {
  it('deletes the user with their passkeys and sessions, and nobody else', async () => {
    const env = testEnv();
    addSignedInUser(env.DB, { id: 'user-2', name: 'Bea' }, 'bea-token');
    const addPasskey = env.DB.sqlite.prepare(
      'INSERT INTO passkeys (id, user_id, public_key, counter, created_at) VALUES (?, ?, ?, 0, ?)',
    );
    addPasskey.run('key-test', TEST_USER.id, new Uint8Array([1]), NOW);
    addPasskey.run('key-bea', 'user-2', new Uint8Array([2]), NOW);

    const res = await app.request('/api/me', { method: 'DELETE', headers: SIGNED_IN }, env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(rows(env, 'SELECT id FROM users')).toEqual([{ id: 'user-2' }]);
    expect(rows(env, 'SELECT id FROM passkeys')).toEqual([{ id: 'key-bea' }]);
    expect(rows(env, 'SELECT token_hash FROM sessions')).toEqual([{ token_hash: hash('bea-token') }]);
    expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `npx vitest run worker/sessions.test.ts`
Expected: FAIL. Locked routes answer 400 or 404, not 401, and `/api/me` and `/api/auth/logout` don't exist.

- [ ] **Step 4: Move `readJson` into its own file**

Create `worker/readJson.ts`:

```ts
// Parse a JSON body. Anything that isn't a JSON object becomes {}, so each route's checks reject it.
// Bodies not sent as application/json are ignored, so a cross-site "simple" POST can't spend our quota.
export async function readJson(req: {
  header(name: string): string | undefined;
  json(): Promise<unknown>;
}): Promise<Record<string, unknown>> {
  if (!req.header('Content-Type')?.toLowerCase().startsWith('application/json')) return {};
  const body: unknown = await req.json().catch(() => null);
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}
```

In `worker/index.ts`, delete the `readJson` function and the two comment lines above it.

- [ ] **Step 5: Write the sessions module**

Create `worker/sessions.ts`:

```ts
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from './index';

export interface SessionUser {
  id: string;
  name: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_DAYS = 365;
const COOKIE_NAME = 'session';

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// The cookie holds a random token. D1 keeps only its SHA-256, so a leaked table can't sign anyone in.
async function hashToken(token: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}

// Page scripts can't read the cookie (HttpOnly), and other sites can't send it (SameSite=Lax).
// Secure everywhere except plain-http localhost in development.
function cookieOptions(c: Context<AppEnv>) {
  return { httpOnly: true, sameSite: 'Lax', path: '/', secure: new URL(c.req.url).protocol === 'https:' } as const;
}

function setSessionCookie(c: Context<AppEnv>, token: string): void {
  setCookie(c, COOKIE_NAME, token, { ...cookieOptions(c), maxAge: (SESSION_DAYS * DAY_MS) / 1000 });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, COOKIE_NAME, cookieOptions(c));
}

// Sign this browser in as the user for SESSION_DAYS. Expired sessions are cleaned up on the way.
export async function startSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(await hashToken(token), userId, now + SESSION_DAYS * DAY_MS, now),
    c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
  ]);
  setSessionCookie(c, token);
}

// Sign this browser out. Works even when it wasn't signed in.
export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, COOKIE_NAME);
  if (token) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hashToken(token)).run();
  }
  clearSessionCookie(c);
}

interface SessionRow {
  token_hash: string;
  expires_at: number;
  id: string;
  name: string;
}

// Sign-in routes and the health check are the only API routes open to signed-out visitors.
function isOpen(path: string): boolean {
  return path === '/api/health' || path.startsWith('/api/auth/');
}

// Every other /api route needs a signed-in user. Handlers read it with c.get('user').
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isOpen(c.req.path)) return next();

  const token = getCookie(c, COOKIE_NAME);
  const now = Date.now();
  const session = token
    ? await c.env.DB.prepare(
        `SELECT sessions.token_hash, sessions.expires_at, users.id, users.name
         FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
      )
        .bind(await hashToken(token), now)
        .first<SessionRow>()
    : null;
  if (!token || !session) return c.json({ error: 'Please sign in.' }, 401);

  // Push the year forward at most once a day, so most requests don't write to D1.
  if (session.expires_at < now + (SESSION_DAYS - 1) * DAY_MS) {
    await c.env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
      .bind(now + SESSION_DAYS * DAY_MS, session.token_hash)
      .run();
    setSessionCookie(c, token);
  }

  c.set('user', { id: session.id, name: session.name });
  await next();
};
```

- [ ] **Step 6: Write the account routes**

Create `worker/auth.ts`:

```ts
import { Hono } from 'hono';
import type { AppEnv } from './index';
import { clearSessionCookie, endSession } from './sessions';

// Sign-out and the signed-in account. Mounted at /api.
const auth = new Hono<AppEnv>();

auth.post('/auth/logout', async (c) => {
  await endSession(c);
  return c.json({ signedOut: true });
});

auth.get('/me', (c) => c.json({ user: c.get('user') }));

// Deleting the user deletes their passkeys and sessions too (ON DELETE CASCADE).
auth.delete('/me', async (c) => {
  // requireUser ran first, so there is a user.
  const user = c.get('user')!;
  await c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
  clearSessionCookie(c);
  return c.json({ deleted: true });
});

export default auth;
```

- [ ] **Step 7: Wire it into the Worker**

In `worker/index.ts`:

Add these imports below the existing ones:

```ts
import auth from './auth';
import { readJson } from './readJson';
import { requireUser, type SessionUser } from './sessions';
```

Replace `export type AppEnv = { Bindings: Bindings };` with:

```ts
// `user` is set by requireUser on every route that needs a signed-in user.
export type AppEnv = { Bindings: Bindings; Variables: { user?: SessionUser } };
```

Replace the `rateLimit` middleware and its two comment lines with:

```ts
// Best effort only: Cloudflare counts per location, and enforcement on the Free plan is unconfirmed.
// Signed-in routes count per account. Sign-in routes have no account yet, so they count per IP.
const rateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  const key = user ? `${c.req.path}:user:${user.id}` : `${c.req.path}:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`;
  const { success } = await c.env.LIMITER.limit({ key });
  if (!success) {
    return c.json({ error: 'Too many requests. Please wait a minute and try again.', retryable: true }, 429);
  }
  await next();
};
```

Directly after the `app.use('/api/*', bodyLimit(...))` call, add:

```ts
// Every /api route except sign-in and the health check needs a signed-in user.
app.use('/api/*', requireUser);

app.route('/api', auth);
```

- [ ] **Step 8: Sign in the existing route tests**

In `worker/index.test.ts`:
- Change the import from `./test-helpers` to `import { fakeImages, postJson, rateLimiter, SIGNED_IN, testEnv } from './test-helpers';`.
- `'answers unknown API paths with a JSON 404'`: `app.request('/api/nope', {}, testEnv())` becomes `app.request('/api/nope', { headers: SIGNED_IN }, testEnv())`.
- `'refuses bodies over 15 MB'`: change its headers to `{ 'Content-Type': 'application/json', ...SIGNED_IN }`.
- `'rejects a malformed JSON body'`: change its headers to `{ 'Content-Type': 'application/json', ...SIGNED_IN }`.
- `'ignores a body that was not sent as JSON'`: change its headers to `{ 'Content-Type': 'text/plain', ...SIGNED_IN }`.
- In `describe('GET /api/weather')`, change the second argument of all four `app.request('/api/weather?…', {}, testEnv())` calls from `{}` to `{ headers: SIGNED_IN }`.
- Replace the test `'limits per path and client IP'` with:

```ts
  it('limits per path and account', async () => {
    const limiter = rateLimiter(true);
    await remove({ image: photo }, testEnv({ IMAGES: fakeImages().binding, LIMITER: limiter }));
    expect(limiter.keys).toEqual(['/api/remove-background:user:user-test']);
  });
```

- [ ] **Step 9: Run every check**

Run: `npm test && npm run lint && npm run typecheck && npm run build`
Expected: all pass, including the new `worker/sessions.test.ts` (17 tests).

- [ ] **Step 10: Commit**

```bash
git add worker/readJson.ts worker/sessions.ts worker/auth.ts worker/sessions.test.ts worker/index.ts worker/test-helpers.ts worker/index.test.ts
git commit -m "Require a signed-in session on the API, with sign-out and /api/me

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Face ID sign-up and sign-in routes

**Files:**
- Modify: `package.json` and `package-lock.json` (via `npm install`), `worker/auth.ts`, `worker/index.ts`
- Create: `worker/auth.test.ts`

**Interfaces:**
- Consumes: `startSession`, `endSession`, `clearSessionCookie` (Task 2); `readJson` (Task 2); `testEnv`, `TestEnv`, `rateLimiter` (Tasks 1–2).
- Produces these routes, which Tasks 4 and 5 call:

| Route | Body | Answer |
|---|---|---|
| `POST /api/auth/register/options` | — | `{ options }`, a `PublicKeyCredentialCreationOptionsJSON` |
| `POST /api/auth/register/verify` | `{ name, response }` | `{ user: { id, name } }` plus the cookie |
| `POST /api/auth/login/options` | — | `{ options }`, a `PublicKeyCredentialRequestOptionsJSON` |
| `POST /api/auth/login/verify` | `{ response }` | `{ user: { id, name } }` plus the cookie, or 400 `{ error, unknownCredential: true }` |

  Every other failure is 400 `{ error }`, using the exact wording in Global Constraints.

- [ ] **Step 1: Install the passkey library**

Run: `npm install @simplewebauthn/server@^14.2.1`
Expected: added to `dependencies` in `package.json`.

- [ ] **Step 2: Write the failing tests**

Create `worker/auth.test.ts`:

```ts
import { createHash } from 'node:crypto';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Only the library's two checks of the browser's signed answer are faked. Everything else is real.
vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));

import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import app from './index';
import { rateLimiter, testEnv, type TestEnv } from './test-helpers';

const NOW = Date.UTC(2026, 11, 20, 12);
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const PUBLIC_KEY = new Uint8Array([1, 2, 3, 4]);
const TOO_SLOW = 'That took too long. Please try again.';
const FAILED = "Face ID sign-in didn't work. Please try again.";
const BAD_NAME = 'Please enter a name (up to 40 characters).';
const GONE = "This passkey's account no longer exists.";

type Options = {
  challenge: string;
  rp?: { id: string; name: string };
  user?: { id: string; name: string };
  allowCredentials?: unknown[];
  [key: string]: unknown;
};

function post(env: TestEnv, path: string, body: object = {}, origin = 'http://localhost') {
  return app.request(
    `${origin}${path}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
      body: JSON.stringify(body),
    },
    env,
  );
}

async function optionsFor(env: TestEnv, kind: 'register' | 'login', origin?: string): Promise<Options> {
  const res = await post(env, `/api/auth/${kind}/options`, {}, origin);
  return ((await res.json()) as { options: Options }).options;
}

// What the browser sends back after Face ID. The library's checks are mocked, so only the
// challenge inside clientDataJSON, the passkey id and the user handle matter.
function browserAnswer(challenge: string, { id = 'cred-1', userHandle }: { id?: string; userHandle?: string } = {}) {
  return {
    id,
    rawId: id,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: isoBase64URL.fromUTF8String(JSON.stringify({ type: 'webauthn.get', challenge, origin: 'http://localhost' })),
      attestationObject: 'AA',
      authenticatorData: 'AA',
      signature: 'AA',
      ...(userHandle ? { userHandle } : {}),
    },
  };
}

function registrationPasses(id = 'cred-1') {
  vi.mocked(verifyRegistrationResponse).mockResolvedValue({
    verified: true,
    registrationInfo: { credential: { id, publicKey: PUBLIC_KEY, counter: 0, transports: ['internal', 'hybrid'] } },
  } as never);
}

function authenticationPasses(newCounter = 7) {
  vi.mocked(verifyAuthenticationResponse).mockResolvedValue({ verified: true, authenticationInfo: { newCounter } } as never);
}

// Create an account through the real routes.
async function register(env: TestEnv, name = 'Ana', origin?: string) {
  registrationPasses();
  const options = await optionsFor(env, 'register', origin);
  const res = await post(env, '/api/auth/register/verify', { name, response: browserAnswer(options.challenge) }, origin);
  return { res, options, userId: options.user!.id };
}

const rows = (env: TestEnv, sql: string) => env.DB.sqlite.prepare(sql).all();
const sessionToken = (res: Response) => /session=([0-9a-f]{64});/.exec(res.headers.get('Set-Cookie') ?? '')?.[1];

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('POST /api/auth/register/options', () => {
  it('asks for a passkey that needs Face ID, and saves the challenge for 5 minutes', async () => {
    const env = testEnv();
    const options = await optionsFor(env, 'register');
    expect(options).toMatchObject({
      rp: { name: 'Outfit Darling', id: 'localhost' },
      user: { name: 'Outfit Darling' },
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    expect(rows(env, 'SELECT * FROM challenges')).toEqual([
      { challenge: options.challenge, purpose: 'register', user_id: options.user!.id, expires_at: NOW + 5 * 60 * 1000 },
    ]);
  });

  it('gives each new account its own 16-byte id', async () => {
    const env = testEnv();
    const first = await optionsFor(env, 'register');
    const second = await optionsFor(env, 'register');
    expect(first.user!.id).not.toBe(second.user!.id);
    expect(isoBase64URL.toBuffer(first.user!.id)).toHaveLength(16);
  });

  it("uses the request's host as the passkey domain", async () => {
    const options = await optionsFor(testEnv(), 'register', 'https://outfitdarling.com');
    expect(options.rp!.id).toBe('outfitdarling.com');
  });

  it('deletes expired challenges first', async () => {
    const env = testEnv();
    env.DB.sqlite
      .prepare("INSERT INTO challenges (challenge, purpose, user_id, expires_at) VALUES ('old', 'login', NULL, ?)")
      .run(NOW - 1);
    await optionsFor(env, 'register');
    expect(rows(env, "SELECT challenge FROM challenges WHERE challenge = 'old'")).toEqual([]);
  });
});

describe('POST /api/auth/login/options', () => {
  it('lets the phone offer any of its passkeys, and saves the challenge for 5 minutes', async () => {
    const env = testEnv();
    const options = await optionsFor(env, 'login');
    expect(options).toMatchObject({ rpId: 'localhost', userVerification: 'required' });
    expect(options.allowCredentials ?? []).toEqual([]);
    expect(rows(env, 'SELECT * FROM challenges')).toEqual([
      { challenge: options.challenge, purpose: 'login', user_id: null, expires_at: NOW + 5 * 60 * 1000 },
    ]);
  });
});

describe('POST /api/auth/register/verify', () => {
  it('creates the account and its passkey, and signs in', async () => {
    const env = testEnv();
    const { res, options, userId } = await register(env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: userId, name: 'Ana' } });
    expect(verifyRegistrationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: options.challenge,
        expectedOrigin: 'http://localhost',
        expectedRPID: 'localhost',
        requireUserVerification: true,
      }),
    );
    expect(rows(env, `SELECT * FROM users WHERE id = '${userId}'`)).toEqual([{ id: userId, name: 'Ana', created_at: NOW }]);
    expect(rows(env, 'SELECT * FROM passkeys')).toEqual([
      {
        id: 'cred-1',
        user_id: userId,
        public_key: PUBLIC_KEY,
        counter: 0,
        transports: '["internal","hybrid"]',
        created_at: NOW,
        last_used_at: null,
      },
    ]);
    const token = sessionToken(res);
    expect(token).toBeDefined();
    expect(rows(env, `SELECT token_hash, expires_at FROM sessions WHERE user_id = '${userId}'`)).toEqual([
      { token_hash: createHash('sha256').update(token!).digest('hex'), expires_at: NOW + YEAR_MS },
    ]);
  });

  it('trims the name', async () => {
    const { res } = await register(testEnv(), '  Ana  ');
    expect(((await res.json()) as { user: { name: string } }).user.name).toBe('Ana');
  });

  it('accepts a 40-character name', async () => {
    const { res } = await register(testEnv(), 'x'.repeat(40));
    expect(res.status).toBe(200);
  });

  it.each([
    ['an empty name', '   '],
    ['a 41-character name', 'x'.repeat(41)],
    ['a missing name', undefined],
  ])('refuses %s without using up the challenge', async (_label, name) => {
    const env = testEnv();
    registrationPasses();
    const options = await optionsFor(env, 'register');

    const res = await post(env, '/api/auth/register/verify', { name, response: browserAnswer(options.challenge) });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: BAD_NAME });
    expect(rows(env, 'SELECT challenge FROM challenges')).toEqual([{ challenge: options.challenge }]);
    expect(verifyRegistrationResponse).not.toHaveBeenCalled();
  });

  it('refuses a challenge the second time', async () => {
    const env = testEnv();
    const { options } = await register(env);
    const again = await post(env, '/api/auth/register/verify', {
      name: 'Ana',
      response: browserAnswer(options.challenge, { id: 'cred-2' }),
    });
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: TOO_SLOW });
  });

  it('refuses a challenge after 5 minutes, and deletes it', async () => {
    const env = testEnv();
    registrationPasses();
    const options = await optionsFor(env, 'register');
    vi.setSystemTime(NOW + 5 * 60 * 1000 + 1);

    const res = await post(env, '/api/auth/register/verify', { name: 'Ana', response: browserAnswer(options.challenge) });

    expect(await res.json()).toEqual({ error: TOO_SLOW });
    expect(rows(env, 'SELECT * FROM challenges')).toEqual([]);
  });

  it('refuses a sign-in challenge', async () => {
    const env = testEnv();
    registrationPasses();
    const options = await optionsFor(env, 'login');
    const res = await post(env, '/api/auth/register/verify', { name: 'Ana', response: browserAnswer(options.challenge) });
    expect(await res.json()).toEqual({ error: TOO_SLOW });
  });

  it('refuses an answer without a readable challenge', async () => {
    const res = await post(testEnv(), '/api/auth/register/verify', { name: 'Ana', response: { id: 'x' } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: TOO_SLOW });
  });

  it.each([
    ['says no', () => vi.mocked(verifyRegistrationResponse).mockResolvedValue({ verified: false } as never)],
    ['throws', () => vi.mocked(verifyRegistrationResponse).mockRejectedValue(new Error('bad signature'))],
  ])('creates nothing when the passkey check %s', async (_label, fail) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = testEnv();
    const options = await optionsFor(env, 'register');
    fail();

    const res = await post(env, '/api/auth/register/verify', { name: 'Ana', response: browserAnswer(options.challenge) });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: FAILED });
    expect(rows(env, 'SELECT id FROM users')).toEqual([{ id: 'user-test' }]);
    expect(rows(env, 'SELECT * FROM passkeys')).toEqual([]);
  });
});

describe('POST /api/auth/login/verify', () => {
  async function signIn(env: TestEnv, answer: (challenge: string) => object) {
    const options = await optionsFor(env, 'login');
    return { options, res: await post(env, '/api/auth/login/verify', { response: answer(options.challenge) }) };
  }

  it('signs in with a saved passkey and saves its counter', async () => {
    const env = testEnv();
    const { userId } = await register(env);
    vi.setSystemTime(NOW + 1000);
    authenticationPasses(7);

    const { options, res } = await signIn(env, (challenge) => browserAnswer(challenge, { userHandle: userId }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: userId, name: 'Ana' } });
    expect(verifyAuthenticationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: options.challenge,
        expectedOrigin: 'http://localhost',
        expectedRPID: 'localhost',
        requireUserVerification: true,
        credential: { id: 'cred-1', publicKey: PUBLIC_KEY, counter: 0, transports: ['internal', 'hybrid'] },
      }),
    );
    expect(rows(env, 'SELECT counter, last_used_at FROM passkeys')).toEqual([{ counter: 7, last_used_at: NOW + 1000 }]);
    expect(sessionToken(res)).toBeDefined();
  });

  it('signs in when the phone sends no user handle', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const { res } = await signIn(env, (challenge) => browserAnswer(challenge));
    expect(res.status).toBe(200);
  });

  it("says so when the passkey's account no longer exists", async () => {
    const { res } = await signIn(testEnv(), (challenge) => browserAnswer(challenge, { id: 'unknown-key' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: GONE, unknownCredential: true });
  });

  it('refuses a passkey answering for another account', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const { res } = await signIn(env, (challenge) => browserAnswer(challenge, { userHandle: 'someone-else' }));
    expect(await res.json()).toEqual({ error: FAILED });
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  it('refuses a challenge the second time', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const { options } = await signIn(env, (challenge) => browserAnswer(challenge));
    const again = await post(env, '/api/auth/login/verify', { response: browserAnswer(options.challenge) });
    expect(await again.json()).toEqual({ error: TOO_SLOW });
  });

  it('refuses a sign-up challenge', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const options = await optionsFor(env, 'register');
    const res = await post(env, '/api/auth/login/verify', { response: browserAnswer(options.challenge) });
    expect(await res.json()).toEqual({ error: TOO_SLOW });
  });

  it('keeps the counter and signs nobody in when the passkey check says no', async () => {
    const env = testEnv();
    await register(env);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({ verified: false, authenticationInfo: { newCounter: 9 } } as never);

    const { res } = await signIn(env, (challenge) => browserAnswer(challenge));

    expect(await res.json()).toEqual({ error: FAILED });
    expect(rows(env, 'SELECT counter FROM passkeys')).toEqual([{ counter: 0 }]);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });
});

describe('the session cookie', () => {
  it('is HttpOnly, SameSite=Lax and a year long, without Secure on http', async () => {
    const { res } = await register(testEnv());
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('Max-Age=31536000');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Secure');
  });

  it('is Secure on https', async () => {
    const { res } = await register(testEnv(), 'Ana', 'https://outfitdarling.com');
    expect(res.headers.get('Set-Cookie')).toContain('Secure');
  });

  it('signs in for real: GET /api/me knows the new account', async () => {
    const env = testEnv();
    const { res, userId } = await register(env);
    const me = await app.request('/api/me', { headers: { Cookie: `session=${sessionToken(res)}` } }, env);
    expect(await me.json()).toEqual({ user: { id: userId, name: 'Ana' } });
  });
});

describe('rate limits on sign-in', () => {
  it('count sign-up and sign-in per IP', async () => {
    const limiter = rateLimiter(true);
    const env = testEnv({ LIMITER: limiter });
    await optionsFor(env, 'register');
    await optionsFor(env, 'login');
    expect(limiter.keys).toEqual(['/api/auth/register/options:203.0.113.7', '/api/auth/login/options:203.0.113.7']);
  });

  it('answer 429 when the limit is reached', async () => {
    const res = await post(testEnv({ LIMITER: rateLimiter(false) }), '/api/auth/login/options');
    expect(res.status).toBe(429);
  });

  it('never limit sign-out', async () => {
    const limiter = rateLimiter(true);
    await post(testEnv({ LIMITER: limiter }), '/api/auth/logout');
    expect(limiter.keys).toEqual([]);
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `npx vitest run worker/auth.test.ts`
Expected: FAIL. The register and login routes answer 404.

- [ ] **Step 4: Write the passkey routes**

Replace all of `worker/auth.ts` with:

```ts
import { Hono, type Context } from 'hono';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import type { AppEnv } from './index';
import { readJson } from './readJson';
import { clearSessionCookie, endSession, startSession } from './sessions';

// Sign-up and sign-in with Face ID (passkeys), sign-out, and the signed-in account. Mounted at /api.

const CHALLENGE_MS = 5 * 60 * 1000;
const MAX_NAME_LENGTH = 40;

const TOO_SLOW = 'That took too long. Please try again.';
const FAILED = "Face ID sign-in didn't work. Please try again.";
const BAD_NAME = 'Please enter a name (up to 40 characters).';
const GONE = "This passkey's account no longer exists.";

type Purpose = 'register' | 'login';

interface PasskeyRow {
  id: string;
  user_id: string;
  name: string;
  public_key: number[]; // D1 returns BLOB columns as arrays of numbers.
  counter: number;
  transports: string | null;
}

const auth = new Hono<AppEnv>();

// The Worker is reached only at outfitdarling.com, and at localhost in development,
// so the address a request came to is the passkey's domain.
function passkeyDomain(c: Context<AppEnv>) {
  const url = new URL(c.req.url);
  return { rpID: url.hostname, origin: url.origin };
}

async function saveChallenge(db: D1Database, challenge: string, purpose: Purpose, userId: string | null) {
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    db.prepare('INSERT INTO challenges (challenge, purpose, user_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind(challenge, purpose, userId, now + CHALLENGE_MS),
  ]);
}

// The challenge Face ID signed, read from the browser's clientDataJSON.
function signedChallenge(response: unknown): string | null {
  try {
    const { clientDataJSON } = (response as { response: { clientDataJSON: string } }).response;
    const { challenge } = JSON.parse(isoBase64URL.toUTF8String(clientDataJSON)) as { challenge?: unknown };
    return typeof challenge === 'string' ? challenge : null;
  } catch {
    return null;
  }
}

// A challenge works once: its row is deleted before the answer is checked, even if the check fails.
// Returns the challenge, plus the new account's id for sign-up, or null if it's unknown or expired.
async function useChallenge(db: D1Database, response: unknown, purpose: Purpose) {
  const challenge = signedChallenge(response);
  if (!challenge) return null;
  const row = await db
    .prepare('DELETE FROM challenges WHERE challenge = ? AND purpose = ? RETURNING user_id, expires_at')
    .bind(challenge, purpose)
    .first<{ user_id: string | null; expires_at: number }>();
  if (!row || row.expires_at < Date.now()) return null;
  return { challenge, userId: row.user_id };
}

auth.post('/auth/register/options', async (c) => {
  const options = await generateRegistrationOptions({
    rpName: 'Outfit Darling',
    rpID: passkeyDomain(c).rpID,
    // The new account's id, which is also the passkey's user handle.
    userID: crypto.getRandomValues(new Uint8Array(16)),
    // A stand-in: the browser swaps in the typed name before Face ID opens.
    userName: 'Outfit Darling',
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  await saveChallenge(c.env.DB, options.challenge, 'register', options.user.id);
  return c.json({ options });
});

auth.post('/auth/register/verify', async (c) => {
  const { name, response } = await readJson(c.req);
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed || trimmed.length > MAX_NAME_LENGTH) return c.json({ error: BAD_NAME }, 400);

  const used = await useChallenge(c.env.DB, response, 'register');
  if (!used?.userId) return c.json({ error: TOO_SLOW }, 400);
  const userId = used.userId;

  const { rpID, origin } = passkeyDomain(c);
  const verification = await verifyRegistrationResponse({
    response: response as RegistrationResponseJSON,
    expectedChallenge: used.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
  }).catch((error: unknown) => {
    console.error('Passkey sign-up failed:', error);
    return null;
  });
  if (!verification?.verified) return c.json({ error: FAILED }, 400);

  const { credential } = verification.registrationInfo;
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(userId, trimmed, now),
    c.env.DB.prepare(
      'INSERT INTO passkeys (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(
      credential.id,
      userId,
      credential.publicKey,
      credential.counter,
      credential.transports ? JSON.stringify(credential.transports) : null,
      now,
    ),
  ]);
  await startSession(c, userId);
  return c.json({ user: { id: userId, name: trimmed } });
});

auth.post('/auth/login/options', async (c) => {
  // No allowCredentials: the phone offers every Outfit Darling passkey it has.
  const options = await generateAuthenticationOptions({ rpID: passkeyDomain(c).rpID, userVerification: 'required' });
  await saveChallenge(c.env.DB, options.challenge, 'login', null);
  return c.json({ options });
});

auth.post('/auth/login/verify', async (c) => {
  const { response } = await readJson(c.req);
  const used = await useChallenge(c.env.DB, response, 'login');
  if (!used) return c.json({ error: TOO_SLOW }, 400);

  const answer = response as AuthenticationResponseJSON;
  const passkey = await c.env.DB.prepare(
    `SELECT passkeys.id, passkeys.user_id, users.name, passkeys.public_key, passkeys.counter, passkeys.transports
     FROM passkeys JOIN users ON users.id = passkeys.user_id
     WHERE passkeys.id = ?`,
  )
    .bind(String(answer.id))
    .first<PasskeyRow>();
  if (!passkey) return c.json({ error: GONE, unknownCredential: true }, 400);
  // The phone names the account the passkey belongs to, and it must be the one on file.
  if (answer.response.userHandle && answer.response.userHandle !== passkey.user_id) {
    return c.json({ error: FAILED }, 400);
  }

  const { rpID, origin } = passkeyDomain(c);
  const verification = await verifyAuthenticationResponse({
    response: answer,
    expectedChallenge: used.challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
    credential: {
      id: passkey.id,
      publicKey: new Uint8Array(passkey.public_key),
      counter: passkey.counter,
      transports: passkey.transports ? (JSON.parse(passkey.transports) as string[]) : undefined,
    },
  }).catch((error: unknown) => {
    console.error('Passkey sign-in failed:', error);
    return null;
  });
  if (!verification?.verified) return c.json({ error: FAILED }, 400);

  await c.env.DB.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?')
    .bind(verification.authenticationInfo.newCounter, Date.now(), passkey.id)
    .run();
  await startSession(c, passkey.user_id);
  return c.json({ user: { id: passkey.user_id, name: passkey.name } });
});

auth.post('/auth/logout', async (c) => {
  await endSession(c);
  return c.json({ signedOut: true });
});

auth.get('/me', (c) => c.json({ user: c.get('user') }));

// Deleting the user deletes their passkeys and sessions too (ON DELETE CASCADE).
auth.delete('/me', async (c) => {
  // requireUser ran first, so there is a user.
  const user = c.get('user')!;
  await c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
  clearSessionCookie(c);
  return c.json({ deleted: true });
});

export default auth;
```

- [ ] **Step 5: Rate limit sign-up and sign-in**

In `worker/index.ts`, directly above `app.route('/api', auth);`, add:

```ts
// Sign-up and sign-in count per IP (there's no account yet), which slows account-making by script.
app.use('/api/auth/register/*', rateLimit);
app.use('/api/auth/login/*', rateLimit);
```

`rateLimit` is declared above these lines, as a `const`, so it is initialized in time.

- [ ] **Step 6: Run the tests**

Run: `npx vitest run worker/auth.test.ts`
Expected: PASS (30 tests).

- [ ] **Step 7: Run every check, and check the Worker's size**

Run: `npm test && npm run lint && npm run typecheck && npm run build`
Expected: all pass.

If `vite build` fails because a dependency of `@simplewebauthn/server` needs a Node built-in, add `"compatibility_flags": ["nodejs_compat"],` to `wrangler.jsonc` after `"compatibility_date"`, then run the build again.

Run: `echo "gzip bytes: $(gzip -c dist/outfit_darling/index.js | wc -c)"`
Expected: under 3,145,728 (Workers Free's 3 MB compressed limit).

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json worker/auth.ts worker/index.ts worker/auth.test.ts
git commit -m "Add Face ID sign-up and sign-in with passkeys

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

If Step 7 needed `nodejs_compat`, also `git add wrangler.jsonc`.

---

### Task 4: The app's sign-in calls

**Files:**
- Modify: `package.json` and `package-lock.json` (via `npm install`), `src/api/config.js`, `src/api/removeBackground.js`, `src/api/stylist.js`, `src/pages/StyleMe.jsx` (CRLF)
- Create: `src/api/auth.js`, `src/api/auth.test.js`, `src/api/config.test.js`

**Interfaces:**
- Consumes: the routes from Task 3, plus `GET`/`DELETE /api/me` and `POST /api/auth/logout` from Task 2.
- Produces, for Task 5:
  - `config.js`:
    - `apiFetch(path, init?) → Promise<Response>`;
    - `onSignedOut(handler)`.
  - `auth.js`:
    - `getMe() → Promise<{ status: 'signed-in', user } | { status: 'signed-out' } | { status: 'offline' }>`;
    - `getSignUpOptions()` and `getSignInOptions()` → `Promise<options>`;
    - `createAccount(name, options) → Promise<user>`;
    - `signIn(options) → Promise<user>`;
    - `signOut() → Promise<void>`;
    - `deleteAccount(user) → Promise<void>`.
  - Errors from server answers carry `fromServer: true`, plus `unknownCredential: true` when the passkey's account is gone. A cancelled Face ID rejects with an error whose `name` is `'NotAllowedError'`.

- [ ] **Step 1: Install the browser library**

Run: `npm install @simplewebauthn/browser@^14.2.0`
Expected: added to `dependencies`.

- [ ] **Step 2: Write the failing tests**

Create `src/api/config.test.js`:

```js
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, onSignedOut } from './config';

afterEach(() => {
  vi.unstubAllGlobals();
  onSignedOut(() => {});
});

describe('apiFetch', () => {
  it('calls the signed-out handler on a 401, and still returns the response', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const handler = vi.fn();
    onSignedOut(handler);

    const response = await apiFetch('/api/outfit', { method: 'POST' });

    expect(response.status).toBe(401);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/outfit', { credentials: 'same-origin', method: 'POST' });
  });

  it.each([200, 400, 403, 429, 500])('leaves a %i alone', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    const handler = vi.fn();
    onSignedOut(handler);
    await apiFetch('/api/weather');
    expect(handler).not.toHaveBeenCalled();
  });
});
```

Create `src/api/auth.test.js`:

```js
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
  sendSignal: vi.fn(),
}));

import { sendSignal, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { createAccount, deleteAccount, getMe, signIn } from './auth';

const GONE = "This passkey's account no longer exists.";
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('location', { hostname: 'outfitdarling.com' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getMe', () => {
  it('is signed in on a 200', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { user: { id: 'u1', name: 'Ana' } })));
    expect(await getMe()).toEqual({ status: 'signed-in', user: { id: 'u1', name: 'Ana' } });
  });

  it('is signed out on a 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: 'Please sign in.' })));
    expect(await getMe()).toEqual({ status: 'signed-out' });
  });

  it('is offline when there is no connection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await getMe()).toEqual({ status: 'offline' });
  });

  it('is offline when the server has trouble', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500, { error: 'Something went wrong.' })));
    expect(await getMe()).toEqual({ status: 'offline' });
  });
});

describe('createAccount', () => {
  it('labels the passkey with the trimmed name and sends both to the server', async () => {
    startRegistration.mockResolvedValue({ id: 'cred-1' });
    const fetchMock = vi.fn(async () => json(200, { user: { id: 'u1', name: 'Ana' } }));
    vi.stubGlobal('fetch', fetchMock);
    const options = { challenge: 'abc', user: { id: 'u1', name: 'Outfit Darling', displayName: '' } };

    expect(await createAccount('  Ana ', options)).toEqual({ id: 'u1', name: 'Ana' });

    expect(startRegistration).toHaveBeenCalledWith({
      optionsJSON: { challenge: 'abc', user: { id: 'u1', name: 'Ana', displayName: 'Ana' } },
    });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/auth/register/verify');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(JSON.parse(init.body)).toEqual({ name: 'Ana', response: { id: 'cred-1' } });
  });

  it("passes the server's message along", async () => {
    startRegistration.mockResolvedValue({ id: 'cred-1' });
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: 'That took too long. Please try again.' })));
    await expect(createAccount('Ana', { challenge: 'abc', user: { id: 'u1' } })).rejects.toMatchObject({
      message: 'That took too long. Please try again.',
      fromServer: true,
    });
  });
});

describe('signIn', () => {
  it('returns the signed-in user', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-1' });
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { user: { id: 'u1', name: 'Ana' } })));
    expect(await signIn({ challenge: 'c' })).toEqual({ id: 'u1', name: 'Ana' });
    expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: 'c' } });
  });

  it('asks the phone to forget a passkey whose account is gone', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-9' });
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: GONE, unknownCredential: true })));

    await expect(signIn({ challenge: 'c' })).rejects.toMatchObject({ message: GONE, unknownCredential: true });

    expect(sendSignal).toHaveBeenCalledWith({ signalName: 'unknownCredential', rpID: 'outfitdarling.com', credentialID: 'cred-9' });
  });

  it('still reports the error when the browser has no passkey signals', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-9' });
    sendSignal.mockRejectedValue(new Error('not supported'));
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: GONE, unknownCredential: true })));
    await expect(signIn({ challenge: 'c' })).rejects.toThrow(GONE);
  });

  it('sends no signal for other failures', async () => {
    startAuthentication.mockResolvedValue({ id: 'cred-1' });
    vi.stubGlobal('fetch', vi.fn(async () => json(400, { error: "Face ID sign-in didn't work. Please try again." })));
    await expect(signIn({ challenge: 'c' })).rejects.toThrow("Face ID sign-in didn't work. Please try again.");
    expect(sendSignal).not.toHaveBeenCalled();
  });
});

describe('deleteAccount', () => {
  it('deletes the account, then tells the phone it has no passkeys left', async () => {
    const fetchMock = vi.fn(async () => json(200, { deleted: true }));
    vi.stubGlobal('fetch', fetchMock);

    await deleteAccount({ id: 'u1', name: 'Ana' });

    expect(fetchMock).toHaveBeenCalledWith('/api/me', { method: 'DELETE', credentials: 'same-origin' });
    expect(sendSignal).toHaveBeenCalledWith({
      signalName: 'allAcceptedCredentials',
      rpID: 'outfitdarling.com',
      userID: 'u1',
      allAcceptedCredentialIDs: [],
    });
  });

  it('throws, and sends no signal, when the server could not delete', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(500, { error: 'Something went wrong.' })));
    await expect(deleteAccount({ id: 'u1', name: 'Ana' })).rejects.toThrow('Could not delete your account. Please try again.');
    expect(sendSignal).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `npx vitest run src/api`
Expected: FAIL. `apiFetch`, `onSignedOut` and `./auth` don't exist.

- [ ] **Step 4: Add `apiFetch` and `onSignedOut`**

Append to `src/api/config.js`:

```js

let signedOutHandler = () => {};

// App.jsx sets this, so a request answered "please sign in" brings back the welcome window.
export function onSignedOut(handler) {
  signedOutHandler = handler;
}

// fetch for the app's own API. A 401 means this device's session has ended,
// for example after the account was deleted on another device.
export async function apiFetch(path, init = {}) {
  const response = await fetch(`${API_URL}${path}`, { credentials: 'same-origin', ...init });
  if (response.status === 401) signedOutHandler();
  return response;
}
```

- [ ] **Step 5: Write the sign-in calls**

Create `src/api/auth.js`:

```js
import { sendSignal, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { API_URL } from './config';

// Who is signed in on this device. 'offline' covers no connection and any server trouble,
// so the app can still open with what's saved on the phone.
export async function getMe() {
  try {
    const response = await fetch(`${API_URL}/api/me`, { credentials: 'same-origin' });
    if (response.status === 401) return { status: 'signed-out' };
    if (!response.ok) return { status: 'offline' };
    const { user } = await response.json();
    return { status: 'signed-in', user };
  } catch {
    return { status: 'offline' };
  }
}

async function post(path, body = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // fromServer: the message was written for people, so the welcome window shows it as is.
    throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), {
      fromServer: Boolean(data.error),
      unknownCredential: data.unknownCredential === true,
    });
  }
  return data;
}

// One-time challenges, fetched before the tap: Safari opens Face ID only directly on a tap.
export async function getSignUpOptions() {
  return (await post('/api/auth/register/options')).options;
}

export async function getSignInOptions() {
  return (await post('/api/auth/login/options')).options;
}

// Face ID makes a passkey labelled with the name. The server saves it and signs in.
export async function createAccount(name, options) {
  const label = name.trim();
  const response = await startRegistration({
    optionsJSON: { ...options, user: { ...options.user, name: label, displayName: label } },
  });
  return (await post('/api/auth/register/verify', { name: label, response })).user;
}

export async function signIn(options) {
  const response = await startAuthentication({ optionsJSON: options });
  try {
    return (await post('/api/auth/login/verify', { response })).user;
  } catch (error) {
    // The passkey's account was deleted, so ask the phone to forget the passkey.
    if (error.unknownCredential) {
      await quietly(sendSignal({ signalName: 'unknownCredential', rpID: location.hostname, credentialID: response.id }));
    }
    throw error;
  }
}

export async function signOut() {
  await post('/api/auth/logout');
}

export async function deleteAccount(user) {
  const response = await fetch(`${API_URL}/api/me`, { method: 'DELETE', credentials: 'same-origin' });
  // A 401 means the account or this session is already gone, which is what was asked for.
  if (!response.ok && response.status !== 401) throw new Error('Could not delete your account. Please try again.');
  // Tell the phone this account has no passkeys left, so it removes them.
  await quietly(
    sendSignal({ signalName: 'allAcceptedCredentials', rpID: location.hostname, userID: user.id, allAcceptedCredentialIDs: [] }),
  );
}

// Passkey signals are a nicety that older browsers don't have.
async function quietly(promise) {
  try {
    await promise;
  } catch {
    // Not supported here.
  }
}
```

- [ ] **Step 6: Send the app's existing API calls through `apiFetch`**

`src/api/removeBackground.js`:
- `import { API_URL } from './config';` becomes `import { apiFetch } from './config';`.
- `response = await fetch(\`${API_URL}/api/remove-background\`, {` becomes `response = await apiFetch('/api/remove-background', {`.

`src/api/stylist.js`:
- `import { API_URL } from './config';` becomes `import { apiFetch } from './config';`.
- `response = await fetch(\`${API_URL}/api/recommend-outfit\`, {` becomes `response = await apiFetch('/api/recommend-outfit', {`.

`src/pages/StyleMe.jsx` uses CRLF line endings. Edit it with this script, saved as `edit-styleme.mjs` in a scratch folder outside the repo and run with `node <path>/edit-styleme.mjs` from the repo root:

```js
import { readFileSync, writeFileSync } from 'node:fs'

const file = 'src/pages/StyleMe.jsx'
let text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
const swaps = [
  ["import { API_URL } from '../api/config';", "import { apiFetch } from '../api/config';"],
  ['await fetch(`${API_URL}/api/outfit`, {', "await apiFetch('/api/outfit', {"],
  ['await fetch(`${API_URL}/api/weather?${params}`);', 'await apiFetch(`/api/weather?${params}`);'],
]
for (const [from, to] of swaps) {
  if (text.split(from).length !== 2) throw new Error(`Expected exactly one: ${from}`)
  text = text.replace(from, () => to)
}
writeFileSync(file, text.replace(/\n/g, '\r\n'))
console.log('StyleMe.jsx updated')
```

Run: `awk '/\r$/{c++} END{print c"/"NR}' src/pages/StyleMe.jsx && grep -n "API_URL\|apiFetch" src/pages/StyleMe.jsx src/api/removeBackground.js src/api/stylist.js`
Expected: `664/664`, with no `API_URL` left in those three files. `apiFetch` appears at the import and at each call.

- [ ] **Step 7: Run every check**

Run: `npm test && npm run lint && npm run typecheck && npm run build`
Expected: all pass. The new `src/api` tests are 6 in `config.test.js` and 12 in `auth.test.js`.

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json src/api/config.js src/api/config.test.js src/api/auth.js src/api/auth.test.js src/api/removeBackground.js src/api/stylist.js src/pages/StyleMe.jsx
git commit -m "Add the app's passkey sign-in calls, and notice when a session ends

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Welcome window, account button, and the end-to-end check

**Files:**
- Create: `src/components/WelcomeScreen.jsx`, `src/components/WelcomeScreen.css`, `src/components/AccountMenu.jsx`, `src/components/AccountMenu.css`
- Modify: `src/App.jsx`, `src/App.css`

**Interfaces:**
- Consumes: everything Task 4 produces.
- Produces:
  - `<WelcomeScreen onSignedIn={(user) => …} />`;
  - `<AccountMenu user={user} onSignedOut={() => …} />`, whose button has the class `account-button`.

- [ ] **Step 1: Write the welcome window**

Create `src/components/WelcomeScreen.jsx`:

```jsx
import { useCallback, useEffect, useState } from 'react'
import { createAccount, getSignInOptions, getSignUpOptions, signIn } from '../api/auth'
import './RetroModal.css'
import './WelcomeScreen.css'

const MAX_NAME_LENGTH = 40
// The server's challenges last 5 minutes, so fetch a fresh one before that.
const REFRESH_MS = 4 * 60 * 1000
const CANCELLED = 'Face ID was cancelled.'
const GETTING_READY = 'Getting ready. Please tap again.'
const BAD_NAME = 'Please enter a name (up to 40 characters).'

function messageFor(error) {
  if (error?.name === 'NotAllowedError') return CANCELLED
  if (error?.fromServer) return error.message
  return "Face ID sign-in didn't work. Please try again."
}

// Safari opens Face ID only directly on a tap, so each one-time challenge is fetched before the tap.
// It's refreshed every 4 minutes while `active`, and refetched with `refresh` after a failed attempt.
function usePrefetchedOptions(load, active) {
  const [options, setOptions] = useState(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
    if (!active) return undefined
    let cancelled = false
    const fetchOptions = () =>
      load().then(
        (fresh) => {
          if (!cancelled) setOptions(fresh)
        },
        () => {
          if (!cancelled) setOptions(null)
        },
      )
    fetchOptions()
    const timer = setInterval(fetchOptions, REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [load, active, round])

  const refresh = useCallback(() => {
    setOptions(null)
    setRound((value) => value + 1)
  }, [])

  return [options, refresh]
}

export default function WelcomeScreen({ onSignedIn }) {
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [signInOptions, refreshSignIn] = usePrefetchedOptions(getSignInOptions, !creating)
  const [signUpOptions, refreshSignUp] = usePrefetchedOptions(getSignUpOptions, creating)

  // Face ID must open within the tap, so nothing is awaited before signIn / createAccount.
  async function handleSignIn() {
    if (!signInOptions) {
      setMessage(GETTING_READY)
      refreshSignIn()
      return
    }
    setMessage('')
    setBusy(true)
    try {
      onSignedIn(await signIn(signInOptions))
    } catch (error) {
      setMessage(messageFor(error))
      refreshSignIn()
      setBusy(false)
    }
  }

  async function handleCreate(event) {
    event.preventDefault()
    const label = name.trim()
    if (!label || label.length > MAX_NAME_LENGTH) {
      setMessage(BAD_NAME)
      return
    }
    if (!signUpOptions) {
      setMessage(GETTING_READY)
      refreshSignUp()
      return
    }
    setMessage('')
    setBusy(true)
    try {
      onSignedIn(await createAccount(label, signUpOptions))
    } catch (error) {
      setMessage(messageFor(error))
      refreshSignUp()
      setBusy(false)
    }
  }

  function switchTo(nextCreating) {
    setCreating(nextCreating)
    setMessage('')
  }

  // Cancelling Face ID, or tapping before the challenge arrives, isn't an error.
  const isNote = message === CANCELLED || message === GETTING_READY
  const messageLine = message && (
    <p className={isNote ? 'welcome-note' : 'od-error'} role={isNote ? 'status' : 'alert'}>
      {message}
    </p>
  )

  return (
    <main className="app-main welcome-main">
      <section className="od-modal welcome-window" aria-labelledby="welcome-title">
        <div className="od-modal-header">
          <strong id="welcome-title">Welcome to Outfit Darling</strong>
        </div>
        <div className="od-modal-body">
          {creating ? (
            <form className="od-form" onSubmit={handleCreate}>
              <label className="od-field">
                What should Darling call you?
                <input
                  name="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={MAX_NAME_LENGTH}
                  autoComplete="given-name"
                />
              </label>
              {messageLine}
              <button type="submit" className="od-primary-btn" disabled={busy}>
                Create account
              </button>
              <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => switchTo(false)}>
                Back
              </button>
            </form>
          ) : (
            <div className="od-form">
              <p className="welcome-intro">Sign in to use Outfit Darling. Face ID keeps it quick: there's no password to remember.</p>
              {messageLine}
              <button type="button" className="od-primary-btn" disabled={busy} onClick={handleSignIn}>
                Sign in with Face ID
              </button>
              <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => switchTo(true)}>
                Create my account
              </button>
            </div>
          )}
        </div>
      </section>
    </main>
  )
}
```

Create `src/components/WelcomeScreen.css`:

```css
/* The signed-out welcome window: the pop-up window style, shown in the page instead of over it. */

.welcome-main {
  display: flex;
  justify-content: center;
  padding: 32px 18px;
}

.welcome-window {
  max-height: none;
}

.welcome-intro,
.welcome-note {
  margin: 0;
  color: var(--plum);
  font-size: 0.9rem;
}

.welcome-note {
  font-size: 0.85rem;
}
```

- [ ] **Step 2: Write the account button**

Create `src/components/AccountMenu.jsx`:

```jsx
import { useState } from 'react'
import { deleteAccount, signOut } from '../api/auth'
import RetroModal from './RetroModal'
import './AccountMenu.css'

// The header's account button, and its window with Sign out and Delete my account.
export default function AccountMenu({ user, onSignedOut }) {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  function close() {
    setOpen(false)
    setConfirming(false)
    setMessage('')
  }

  // Sign out on the server first: the page can't clear the session cookie itself.
  async function handleSignOut() {
    setBusy(true)
    try {
      await signOut()
      onSignedOut()
    } catch {
      setMessage('Could not sign out. Check your connection and try again.')
      setBusy(false)
    }
  }

  async function handleDelete() {
    setBusy(true)
    try {
      await deleteAccount(user)
      onSignedOut()
    } catch {
      setMessage('Could not delete your account. Please try again.')
      setBusy(false)
    }
  }

  return (
    <>
      <button type="button" className="account-button" title="Your account" onClick={() => setOpen(true)}>
        {user.name}
      </button>
      {open && (
        <RetroModal title="Your account" onClose={close}>
          <div className="od-form">
            {confirming ? (
              <>
                <p className="account-text">Delete your account? This can't be undone.</p>
                <button type="button" className="od-primary-btn" disabled={busy} onClick={handleDelete}>
                  Delete
                </button>
                <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                <p className="account-text">Signed in as {user.name}</p>
                <button type="button" className="od-primary-btn" disabled={busy} onClick={handleSignOut}>
                  Sign out
                </button>
                <button type="button" className="od-secondary-btn" disabled={busy} onClick={() => setConfirming(true)}>
                  Delete my account
                </button>
              </>
            )}
            {message && (
              <p className="od-error" role="alert">
                {message}
              </p>
            )}
          </div>
        </RetroModal>
      )}
    </>
  )
}
```

Create `src/components/AccountMenu.css`:

```css
/* The account button sits in the header's top-right corner. A long name is cut off with "…". */
.account-button {
  position: absolute;
  top: 8px;
  right: 10px;
  max-width: min(40vw, 220px);
  padding: 5px 10px;
  overflow: hidden;
  background: #fff;
  border: 1px solid #dcb9cb;
  border-radius: 999px;
  color: var(--plum);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.account-text {
  margin: 0;
  color: var(--plum);
}
```

In `src/App.css`, inside the `.app-header {` rule, add `position: relative;` after `border-bottom: 2px solid var(--border);`, so the account button can sit in its corner.

- [ ] **Step 3: Show the welcome window or the app**

In `src/App.jsx`:

Add these imports after `import './App.css'`:

```jsx
import { getMe } from './api/auth'
import { onSignedOut } from './api/config'
import AccountMenu from './components/AccountMenu'
import WelcomeScreen from './components/WelcomeScreen'
```

Add this directly after `const [styleDraft, setStyleDraft] = useState(emptyDraft)`:

```jsx
  // Who is signed in: 'checking' until GET /api/me answers, then 'signed-in' (with the user),
  // 'signed-out', or 'offline' (no connection: the app opens with what's on the phone).
  const [account, setAccount] = useState({ status: 'checking' })

  useEffect(() => {
    let cancelled = false
    getMe().then((result) => {
      if (!cancelled) setAccount(result)
    })
    // Any request answered "please sign in" brings back the welcome window.
    onSignedOut(() => setAccount({ status: 'signed-out' }))
    return () => {
      cancelled = true
      onSignedOut(() => {})
    }
  }, [])
```

Directly above the main `return (` (the one that starts with `<div className="app-shell">`), add:

```jsx
  if (account.status === 'checking') return null
```

In the header, after `<img src={flowerDecor} alt="" className="app-header-decor" />`, add:

```jsx
        {account.status === 'signed-in' && (
          <AccountMenu user={account.user} onSignedOut={() => setAccount({ status: 'signed-out' })} />
        )}
```

Wrap `<main className="app-main">` … `</nav>` so a signed-out person sees the welcome window instead. Directly before `<main className="app-main">` insert:

```jsx
      {account.status === 'signed-out' ? (
        <WelcomeScreen onSignedIn={(user) => setAccount({ status: 'signed-in', user })} />
      ) : (
        <>
```

Directly after the closing `</nav>` insert:

```jsx
        </>
      )}
```

Leave the lines between them as they are. The closet, looks and plans still load from the phone on open, as before.

- [ ] **Step 4: Run every check**

Run: `npm test && npm run lint && npm run typecheck && npm run build`
Expected: all pass, with no new lint warnings.

- [ ] **Step 5: End-to-end check with a simulated Face ID**

Save this as `e2e-signin.mjs` in a scratch folder outside the repo:

```js
// End-to-end check of Face ID sign-in, with Chrome's simulated authenticator standing in for Face ID.
// Usage: node e2e-signin.mjs <app URL> <screenshot folder>
// Chrome must already be running headless with --remote-debugging-port=9336.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const base = process.argv[2] ?? 'http://localhost:5199'
const shots = process.argv[3] ?? '.'
const targets = await (await fetch('http://127.0.0.1:9336/json/list')).json()
const page = targets.find((target) => target.type === 'page')
const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }))

let lastId = 0
const pending = new Map()
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  const waiter = pending.get(message.id)
  if (!waiter) return
  pending.delete(message.id)
  if (message.error) waiter.reject(new Error(message.error.message))
  else waiter.resolve(message.result)
})
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++lastId
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })

async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(expression, label, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await evaluate(expression).catch(() => false)) return
    await sleep(200)
  }
  throw new Error(`Timed out waiting for ${label}`)
}
const pageHas = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`
const signedIn = `!!document.querySelector('.account-button')`
const click = (text) =>
  evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(text)})
    if (!button) throw new Error('No button: ' + ${JSON.stringify(text)})
    button.click()
    return true
  })()`)
async function screenshot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'))
}

let failures = 0
function check(label, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failures += 1
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await send('WebAuthn.enable', { enableUI: false })
const { authenticatorId } = await send('WebAuthn.addVirtualAuthenticator', {
  options: {
    protocol: 'ctap2',
    ctap2Version: 'ctap2_1',
    transport: 'internal',
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
  },
})

// 1. Signed out: the welcome window.
await send('Page.navigate', { url: base })
await waitFor(pageHas('Welcome to Outfit Darling'), 'the welcome window')
check('signed out: the welcome window shows', true)
await screenshot('1-welcome')

// 2. Create an account.
await click('Create my account')
await waitFor(`!!document.querySelector('input[name="name"]')`, 'the name field')
await evaluate(`(() => {
  const input = document.querySelector('input[name="name"]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Test Darling')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  return true
})()`)
await sleep(1000) // the sign-up challenge arrives
await click('Create account')
await waitFor(signedIn, 'the account button after sign-up')
check('sign-up: signed in, with the name on the account button',
  await evaluate(`document.querySelector('.account-button').textContent.includes('Test Darling')`))
const made = (await send('WebAuthn.getCredentials', { authenticatorId })).credentials
check('sign-up: one discoverable passkey was made', made.length === 1 && made[0].isResidentCredential)
await screenshot('2-signed-in')

// 3. Still signed in after a reload.
await send('Page.reload')
await sleep(500)
await waitFor(signedIn, 'the account button after a reload')
check('reload: still signed in', true)

// 4. Sign out.
await evaluate(`(document.querySelector('.account-button').click(), true)`)
await click('Sign out')
await waitFor(pageHas('Welcome to Outfit Darling'), 'the welcome window after signing out')
check('sign-out: back to the welcome window', true)

// 5. A signed-out request is refused.
const status = await evaluate(
  `fetch('/api/recommend-outfit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((response) => response.status)`,
)
check('signed out: Ask Darling answers 401', status === 401)

// 6. Sign back in with the same passkey.
await sleep(1000) // the sign-in challenge arrives
await click('Sign in with Face ID')
await waitFor(signedIn, 'the account button after signing in')
check('sign-in: signed in with the same passkey',
  await evaluate(`document.querySelector('.account-button').textContent.includes('Test Darling')`))

// 7. Delete the account.
await evaluate(`(document.querySelector('.account-button').click(), true)`)
await click('Delete my account')
await waitFor(pageHas("Delete your account? This can't be undone."), 'the delete question')
await screenshot('3-delete-question')
await click('Delete')
await waitFor(pageHas('Welcome to Outfit Darling'), 'the welcome window after deleting')
check('delete: back to the welcome window', true)

// 8. The deleted account's passkey no longer signs in. Chrome may already have removed it after
// the app's signal. Otherwise the app says the account is gone.
const left = (await send('WebAuthn.getCredentials', { authenticatorId })).credentials
await sleep(1000)
await click('Sign in with Face ID')
if (left.length > 0) {
  await waitFor(pageHas("This passkey's account no longer exists."), 'the account-gone message')
  check("deleted account: \"This passkey's account no longer exists.\"", true)
} else {
  await waitFor(pageHas('Face ID was cancelled.'), 'no passkey left to offer')
  check('deleted account: the browser removed the passkey after the signal', true)
}

socket.close()
console.log(failures ? `${failures} check(s) failed` : 'All checks passed')
process.exit(failures ? 1 : 0)
```

Start the app, in the background: `npm run dev -- --port 5199 --strictPort`
Expected:
- The local migration step reports nothing new to apply (or applies `0001_accounts.sql`).
- Vite serves `http://localhost:5199/`.
- The `IMAGES` binding uses the existing `wrangler login`, as `npm run dev` always has.

Start Chrome, in the background:
`"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --remote-debugging-port=9336 --user-data-dir=<scratch folder>/chrome-e2e --no-first-run --no-default-browser-check about:blank`

Run: `node <scratch folder>/e2e-signin.mjs http://localhost:5199 <scratch folder>`
Expected: every line `PASS`, then `All checks passed`.

**If a sign-in route answers 500 with "no such table"**, the Vite plugin keeps its local D1 somewhere other than where `wrangler d1 migrations apply --local` wrote.
1. Run `find .wrangler/state -name "*.sqlite"` to see both locations.
2. Point the plugin at wrangler's folder: `cloudflare({ persistState: { path: '.wrangler/state' } })` in `vite.config.js`.
3. Run the check again.
4. Add `vite.config.js` to this task's commit.

**If verification fails with an origin or RP ID mismatch**, compare `new URL(c.req.url)` in the Worker with the page's `location.origin`. They must match for passkeys to work.

Open the three screenshots and look at them:
- `1-welcome.png`: the window is centred under the title artwork.
- `2-signed-in.png`: the name button sits in the header's top-right corner without covering the title.
- `3-delete-question.png`: the question and the two buttons.

Then stop Chrome and the dev server, by their task ids.

- [ ] **Step 6: Commit**

```bash
git add src/components/WelcomeScreen.jsx src/components/WelcomeScreen.css src/components/AccountMenu.jsx src/components/AccountMenu.css src/App.jsx src/App.css
git commit -m "Show a Face ID welcome window when signed out, and an account button when signed in

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## After the tasks

1. Get a whole-branch review (`git merge-base dev HEAD` to `HEAD`), and fix what it finds.
2. Finish with superpowers:finishing-a-development-branch, merging into `dev`, not `main`.
3. Tell the user what the real-iPhone check needs, after they choose to move `dev` into `main` and deploy:
   - `npm run deploy` adds the tables on Cloudflare and asks them to confirm;
   - then, in the home-screen app: create an account, close the app, reopen it still signed in, sign out, and sign back in with Face ID.
