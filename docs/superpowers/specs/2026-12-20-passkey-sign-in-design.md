# Sign in with Face ID (passkeys): design

Date: 2026-12-20
Status: approved

## Problem

Outfit Darling has no accounts. Anyone who finds outfitdarling.com can use background removal and Ask Darling, which spend the free Cloudflare Images and Gemini limits. Clothes, looks and plans are saved only on the phone, so they can't follow a person to another device.

## Where this fits

Phase 2 ("closet follows your account") is three pieces, each with its own spec, plan and build:

1. **Sign in with Face ID** (this spec).
2. **Sign in with Google**, as a second way into the same account (next spec).
3. **Cloud closet**: clothes, looks and plans saved to the account in D1, with photos in R2 (the spec after that).

All three go to `dev` first. `dev` moves to `main` only when the user asks, so they can go live together.

## Goal

- Anyone can create an account and sign in with Face ID (a passkey). There's nothing to type except a name.
- The app needs an account. Every `/api` route except sign-in and the health check refuses signed-out requests.
- People stay signed in for a year, and the year restarts with use.
- People can sign out and delete their account.
- Without a connection, the app still opens with what's on the phone.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Sign-in method | Passkeys only in this piece; Google comes next | Google's sign-in page leaves an iPhone home-screen app and returns with separate cookies; passkeys work inside the app |
| Who can sign up | Anyone | Each account has its own private data |
| Library | `@simplewebauthn/server` 14 and `@simplewebauthn/browser` 14 | Maintained, runs on Workers, checks every part of a passkey response |
| Account data | Cloudflare D1 database `outfit-darling`, binding `DB` | Free, same account, SQL; the cloud closet will use it too |
| Session | A random token in an HttpOnly cookie; D1 stores only its SHA-256 | A stolen table can't sign anyone in |
| Session length | 365 days, pushed forward at most once a day | Sign in once per device |
| Recovery | None in this piece | Passkeys sync through iCloud Keychain; Google sign-in becomes the way back in |

## What people see

### Signed out: the welcome window

The header title artwork stays. Below it, a window in the Add Clothing window's style, titled "Welcome to Outfit Darling", has two buttons:

- **Create my account** opens a name field: "What should Darling call you?" The name is 1 to 40 characters after trimming spaces. "Create account" then opens Face ID, and the new account is signed in. The name is the passkey's label in iCloud Keychain and on the account button.
- **Sign in with Face ID** opens Face ID, which lists the phone's Outfit Darling passkeys. Picking one signs in.

Messages:

- Face ID cancelled: "Face ID was cancelled." Not shown as an error.
- The passkey's account was deleted: "This passkey's account no longer exists." Where Safari supports it, the app tells the passkey manager to remove that passkey (`PublicKeyCredential.signalUnknownCredential`).
- Anything else: "Face ID sign-in didn't work. Please try again."

Safari opens Face ID only directly on a tap. So the welcome window fetches the one-time challenge before the tap:

- the sign-in challenge when the window opens;
- the sign-up challenge when the name field opens;
- both again every 4 minutes while the window is open, and after any failed attempt.

### Signed in

- The app looks as it does today, plus a small account button in the header showing the person's name. A long name is cut off with "…".
- The account button opens "Your account" with:
  - **Sign out**: ends this device's session and shows the welcome window.
  - **Delete my account**: asks "Delete your account? This can't be undone." with Delete and Cancel. Delete erases the account, its passkeys and its sessions from the server, then shows the welcome window.
- After a delete, where Safari supports it, the app tells the passkey manager that the account has no passkeys left (`PublicKeyCredential.signalAllAcceptedCredentials` with an empty list), so the passkey disappears from iCloud Keychain. Otherwise the person deletes it in the Passwords app.
- If any `/api` request answers 401, the app shows the welcome window. That happens, for example, after the account was deleted on another device.

### Opening the app

The app asks `GET /api/me`:

| Answer | What shows |
|---|---|
| 200 | The app, signed in |
| 401 | The welcome window |
| No connection, or any other answer | The app with what's on the phone, and no account button |

Nothing shows while the answer is pending.

### What stays the same

Clothes, looks and plans stay in the phone's IndexedDB in this piece. Whoever signs in on a phone sees that phone's closet. The cloud closet piece moves them to the account.

## Server

### Database

Migration `migrations/0001_accounts.sql`. Times are milliseconds since 1970 (`Date.now()`). D1 enforces foreign keys, so deleting a user deletes their passkeys and sessions.

```sql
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

### Routes

All the new routes are in `worker/auth.ts`. Request bodies are JSON and go through the existing `readJson` rule: a body not sent as `application/json` counts as empty.

| Route | Body | Answer |
|---|---|---|
| `POST /api/auth/register/options` | none | `{ options }` from `generateRegistrationOptions` |
| `POST /api/auth/register/verify` | `{ name, response }` | `{ user: { id, name } }` and the session cookie |
| `POST /api/auth/login/options` | none | `{ options }` from `generateAuthenticationOptions` |
| `POST /api/auth/login/verify` | `{ response }` | `{ user: { id, name } }` and the session cookie |
| `POST /api/auth/logout` | none | `{ signedOut: true }`; clears the cookie and deletes the session, even when signed out |
| `GET /api/me` | none | `{ user: { id, name } }`, or 401 |
| `DELETE /api/me` | none | `{ deleted: true }`; deletes the user (with passkeys and sessions) and clears the cookie |

**Register options:**

- `rpName` is "Outfit Darling". `rpID` is the request URL's hostname.
- `userID` is the bytes of a new random user id, and `userName` is "Outfit Darling". The browser swaps in the typed name before Face ID opens.
- `attestationType` is "none". `residentKey` and `userVerification` are "required".
- A `register` challenge is saved with the new user id and expires in 5 minutes.

**Login options:**

- `rpID` as above, `userVerification` "required", and an empty `allowCredentials`, so the phone offers every Outfit Darling passkey it has.
- A `login` challenge is saved and expires in 5 minutes.

Both options routes first delete expired challenges.

**Verify, both kinds:**

1. Read the challenge from the response's `clientDataJSON`.
2. Delete its row with the matching purpose, using `DELETE … RETURNING`, so a challenge works only once even if verification then fails.
3. If there's no row, or it has expired: 400 "That took too long. Please try again."
4. Call `verifyRegistrationResponse` or `verifyAuthenticationResponse` with:
   - the saved challenge;
   - `expectedOrigin` = the request URL's origin;
   - `expectedRPID` = its hostname;
   - `requireUserVerification: true`.

**Register verify:**

- The name must be a string of 1 to 40 characters after trimming. Otherwise 400 "Please enter a name (up to 40 characters)." The name is checked before the challenge is used.
- On success it inserts the user and the passkey (id, public key, counter, transports) in one batch, then signs in.

**Login verify:**

- After the challenge step, it finds the passkey by `response.id`. If there's none: 400 `{ error: "This passkey's account no longer exists.", unknownCredential: true }`.
- When the response has a `userHandle`, it must equal the passkey's `user_id`.
- On success it saves the new counter and `last_used_at`, then signs in.

A failed verification answers 400 "Face ID sign-in didn't work. Please try again."

**Signing in:**

1. Make a 32-byte random token and save its SHA-256 with `expires_at` = now + 365 days.
2. Delete expired sessions.
3. Set the cookie: `session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`, plus `Secure` when the request is https. Clearing it sends the same attributes with an empty value and `Max-Age=0`.

**Why the hostname is safe to use.** The Worker is reached only at outfitdarling.com (`workers_dev` is off) and at `localhost` in development, so the request URL's hostname is a trusted passkey domain.

### Requiring sign-in

A `requireUser` middleware runs on every `/api/*` route except `/api/health` and `/api/auth/*`:

1. It reads the `session` cookie and looks up its SHA-256 among unexpired sessions.
2. With no match it answers 401 `{ error: 'Please sign in.' }`.
3. With a match it puts `{ id, name }` in `c.var.user`.
4. When `expires_at` is less than now + 364 days, it sets it to now + 365 days and sends the cookie again. So the year moves forward at most once a day.

### Rate limits

The existing `LIMITER` (10 a minute) gets new keys:

- `/api/auth/*` (except logout): per IP, key `<path>:<ip>`. This slows sign-up by script.
- `/api/remove-background` and `/api/recommend-outfit`: per account, key `<path>:user:<id>`, replacing the per-IP key.

### Configuration

- `wrangler.jsonc`: `"d1_databases": [{ "binding": "DB", "database_name": "outfit-darling", "database_id": "<from d1 create>", "migrations_dir": "migrations" }]`.
- `Bindings` in `worker/index.ts` gets `DB: D1Database`.
- `package.json` scripts:
  - `"dev": "wrangler d1 migrations apply outfit-darling --local --config wrangler.jsonc && vite"`
  - `"deploy": "vite build && wrangler d1 migrations apply outfit-darling --remote --config wrangler.jsonc && wrangler deploy"`
  - When a migration is new, wrangler asks to confirm it once.
  - `--config wrangler.jsonc` makes wrangler read the project's config, not the copy `vite build` writes to `dist/`.
- One-time setup, run by the user or with their OK: `npx wrangler d1 create outfit-darling`. The printed `database_id` goes into `wrangler.jsonc`. It's an id, not a secret.
- README:
  - add the one-time step;
  - note that sign-in works only at https://outfitdarling.com and on `localhost`, not at a LAN address such as 192.168.1.99;
  - change the Workers Builds deploy command so it applies migrations too.

## Front end

- **`src/api/auth.js`:**
  - `getMe()` returns `{ status: 'signed-in', user }`, `{ status: 'signed-out' }` or `{ status: 'offline' }`.
  - `getSignUpOptions()`, `createAccount(name, options)`, `getSignInOptions()` and `signIn(options)` use `startRegistration` and `startAuthentication` from `@simplewebauthn/browser`.
  - `signOut()`, and `deleteAccount(user)`, which also sends the passkey signal described above.
- **`src/api/config.js`:**
  - `apiFetch(path, init)` calls `fetch(API_URL + path, { credentials: 'same-origin', ...init })` and returns the response.
  - On a 401 it first calls the handler set with `onSignedOut(handler)`.
  - The four existing calls use it: `removeBackground.js`, `stylist.js`, and the outfit and weather calls in `StyleMe.jsx`.
  - The unused `CameraUpload.jsx` stays as it is.
- **`src/components/WelcomeScreen.jsx`** and **`.css`**: the welcome window.
- **`src/components/AccountMenu.jsx`**: the header button and the "Your account" window, built with `RetroModal`.
- **`src/App.jsx`:**
  - It keeps a sign-in state: `checking`, `signed-in` (with the user), `signed-out` or `offline`, set from `getMe()` on open.
  - `onSignedOut` switches it to `signed-out`.
  - The closet, looks and plans load from the phone as now. The welcome window only hides the app.

## Testing

### Server (Vitest, Node)

- `worker/test-d1.ts`: a small stand-in for D1 on Node's built-in `node:sqlite`. It runs the real migration files with foreign keys on and supports:
  - `prepare().bind()` with `first()`, `all()` and `run()`;
  - `batch()`.
- `worker/auth.test.ts` mocks only the two `verify…Response` functions of `@simplewebauthn/server` and covers:
  - **Options:** both options routes save a challenge with the right purpose and expiry, and delete expired ones.
  - **Challenges:** a used challenge is refused the second time, an expired one is refused, and a `login` challenge can't be used to register.
  - **Names:** an empty or 41-character name is refused before the challenge is used.
  - **Register:** creates the user and passkey and signs in.
  - **Login:**
    - an unknown passkey answers `unknownCredential: true`;
    - a `userHandle` that doesn't match is refused;
    - success saves the counter and `last_used_at` and signs in.
  - **Cookie:** HttpOnly, SameSite=Lax, a year long, `Secure` only on https. D1 holds the hash, never the token.
  - **Requiring sign-in:**
    - every locked route answers 401 without a session, or with an expired one;
    - `/api/health` and `/api/auth/*` stay open;
    - the expiry moves forward only once a day.
  - **Sign out:** deletes the session and clears the cookie.
  - **Delete:** removes the user, their passkeys and sessions, and leaves other users alone.
  - **Rate limits:** the per-account limit uses the user's id.
- The existing route tests sign in through the stand-in D1 first.

### Front end (Vitest)

- `getMe()` maps 200, 401, a network failure and a 500 to the right status.
- `apiFetch` calls the `onSignedOut` handler on a 401 only.

### End to end (headless Chrome)

The dev server runs on `localhost`, and Chrome's simulated authenticator stands in for Face ID: an internal, user-verifying authenticator with resident keys, added through the DevTools `WebAuthn` domain. The run:

1. creates an account;
2. reloads and is still signed in;
3. signs out;
4. signs back in with the same passkey;
5. deletes the account;
6. confirms that signing in again shows "This passkey's account no longer exists";
7. confirms that `POST /api/recommend-outfit` answers 401 when signed out.

### On the iPhone

After a deploy, the user creates an account in the home-screen app, closes it, reopens it still signed in, signs out, and signs back in with Face ID.

### Every task

`npm test`, `npm run lint`, `npm run typecheck` and `npm run build` pass. The built Worker stays within Workers Free's 3 MB compressed size.

## Risks

| Risk | Plan |
|---|---|
| Someone with iCloud Keychain off loses their phone, and the account is lost | Accepted for this piece; Google sign-in (next piece) gives a second way in |
| Safari refuses Face ID that doesn't follow a tap directly | Challenges are fetched before the tap and refreshed every 4 minutes |
| The passkey library is large, or slow under the 10 ms CPU limit | Check the build size; check CPU time in the Cloudflare dashboard after deploy |
| The vite plugin and `wrangler d1 migrations apply --local` keep local data in different places | Confirm during the build; point both at the same folder if they differ |
| Ed25519 or RSA passkeys | The library supports both; iPhones make ES256 |

## Not in this piece

- Google sign-in, linking it to an account, and a privacy policy page (next piece).
- Moving the closet to the account (the piece after that).
- Email sign-in and account recovery.
- Adding more passkeys from the account window, or editing the name.
- Daily usage caps.
- Renaming "The Fitting Room" in the PWA manifest.
