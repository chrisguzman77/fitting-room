<div align="center">

# ♡ Outfit Darling ♡

*Your closet, your rules, darling.*

**[Visit Our App!](https://outfit-darling-web-production.up.railway.app/)**

<sub>✧ a digital wardrobe ✧ a paper-doll dressing room ✧ a stylist on call ✧</sub>

</div>

---

Remember Cher's computer closet in *Clueless*? You'd click through tops and skirts until the outfit matched, and the screen would say so. **Outfit Darling** is our version of that: a digital wardrobe and outfit planner with a 90s fashion-magazine look, Windows 95-style windows, and a scrapbook feel.

Photograph the clothes you already own and they become cut-out paper dolls in your closet. Flip through them to build outfits, save the ones you love, pin them to the days you'll wear them, and ask Darling, your AI stylist, what to wear when you're stuck.

---

## ✦ Features

### 👚 My Closet
- Add clothing with a photo, a name, a color, a category and a fabric weight (lightweight, medium or heavyweight). Change any of it later with **Edit**, photo included.
- Browse by **Tops, Bottoms, Dresses or Shoes**, then by your own **subcategories** under each one (split by type, color or occasion; a piece can be in several), or search by name, color, category or subcategory.
- **Background removal** (via Cloudflare Images) turns each photo into a clean cut-out. If removal fails, you can try again or keep the original photo.
- Remove pieces you no longer wear.

### ✨ Style Me
- A dressing-room board where you build an outfit piece by piece, with arrow buttons to flip through each slot.
- Switch between **top + bottom** and **dress** outfits, finished with shoes.
- **Style Me!** puts together a random outfit from your closet using the app's rule-based outfit picker. If you've loaded a forecast, it prefers pieces whose fabric weight suits the weather.

### ♡ Ask Darling
- Tell Darling where you're going and the vibe you want, in your own words, or start from an example prompt.
- Darling (Google Gemini) picks an outfit **only from pieces in your closet**, says why it works, and adds a few styling tips.
- Not feeling it? Ask for another look.

### ☁️ Weather-aware styling
- On Style Me, open the **forecast** window, pick a date up to about two weeks ahead and tap **📍 Check forecast**. On My Week, tap **📍 Show forecast** for the week. The app uses your browser location to get that day's high, low and chance of rain from Open-Meteo.
- That forecast then shapes Darling's advice and the Style Me! picker. You can always just describe the weather yourself instead.

### 📅 My Week
- A weekly planner (stored in your account) for pinning outfits to specific dates, with an occasion and notes.
- Plan from a saved look, or start a new outfit for a chosen day.
- View, edit, reschedule or remove planned outfits. Plans further out stay saved until you remove them.

### 📖 Lookbook
- Save your favorite outfits as polaroids in a flip-through lookbook.
- Open a look to see it up close, plan it for a date, take it back into Style Me to restyle, or remove it.

### 📲 Installable web app (PWA)
- Outfit Darling can be installed to a phone's home screen or a desktop like a native app, and updates itself when a new version ships.
- The core app files are cached for offline loading. Your closet, Lookbook and My Week follow your account: they're stored in Cloudflare D1, with photos in Workers KV. The phone keeps a copy in IndexedDB so you can view them offline, but changes need a connection.
- Style Me!, Ask Darling, forecasts and background removal all call the server, so they need an internet connection.

> **Note:** Sign in with Face ID and your closet, looks and plans are there on any device you sign in on. The first time someone signs in, the older closet on that phone moves into their account.
>
> **Rolling back:** after this release, roll the Worker forward rather than back. An older build would show an empty closet on a phone that has already moved (the data stays safe in D1).

---

## ✦ How it works

```
  👚 Add clothing  →  ✨ Build outfits  →  ♡ Save favorites  →  📅 Plan your week  →  💬 Ask Darling
```

1. **Add clothing.** Snap or upload a photo, remove the background, and add its details.
2. **Build outfits.** Flip through your pieces on the Style Me board, or let Style Me! shuffle up a look.
3. **Save favorites.** Keep the outfits you love in your Lookbook.
4. **Plan your week.** Pin looks to the days you'll wear them, with notes for the occasion.
5. **Ask Darling.** When you're stuck, describe your plans and let Darling style you from your own closet.

---

## ✦ Tech stack

| | |
|---|---|
| **Frontend** | React 19, Vite, JavaScript, CSS |
| **Storage** | Cloudflare D1 (closet, looks, plans) + Workers KV (photos); IndexedDB (via `idb-keyval`) keeps a copy on the phone |
| **Accounts** | Face ID sign-in with passkeys (SimpleWebAuthn), stored in Cloudflare D1 |
| **PWA** | `vite-plugin-pwa` (web app manifest + auto-updating service worker) |
| **Backend** | Cloudflare Workers, Hono, TypeScript |
| **AI stylist** | Google Gemini (REST API) |
| **Background removal** | Cloudflare Images (`segment: "foreground"`) |
| **Weather** | Open-Meteo forecast API + browser Geolocation |
| **Hosting** | Cloudflare Workers: one Worker serves the app and the API |
| **Tests** | Vitest |

### Deployment

One Cloudflare Worker, `outfit-darling`, serves the React build as static assets and answers `/api/*`. It lives at **https://outfitdarling.com** only. The domain is registered with Cloudflare on the same account, and the `workers.dev` address is turned off (`routes` and `workers_dev` in `wrangler.jsonc`). Accounts, passkeys, sign-in sessions, items, subcategories, looks, plans and `photo_trash` live in a Cloudflare D1 database, `outfit-darling`, and photos in Workers KV. A cron cleans up deleted photos every 30 minutes. Once Workers Builds is connected (step 4 below), every push to `main` is built and deployed automatically.

First deploy:

1. Run `npx wrangler login`, then `npx wrangler d1 create outfit-darling`, and put the `database_id` it prints into `wrangler.jsonc`. This is already done for outfitdarling.com.
2. Run `npm run deploy`. It builds the app, adds any new database tables on Cloudflare (asking you to confirm them: answer yes, because answering no still deploys the new Worker without its tables; press Ctrl-C to stop instead), and deploys. Deploying connects `outfitdarling.com` and sets up its HTTPS certificate, which can take a few minutes the first time.
3. Run `npx wrangler secret put GEMINI_API_KEY` and paste the key.
4. In the Cloudflare dashboard, open the Worker, go to Settings → Builds, and connect the GitHub repo with branch `main`, build command `npm run build` and deploy command `npx wrangler d1 migrations apply outfit-darling --remote --config wrangler.jsonc && npx wrangler deploy`.

---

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
npm run dev   # http://localhost:5173 — sets up the local database, then runs the app and the API together
```

Face ID sign-in needs `localhost` or https. On a phone, use https://outfitdarling.com: a Wi-Fi address such as http://192.168.1.99:5173 opens the app but can't sign in.

### Settings

| Setting | Where | What it does |
|---|---|---|
| `GEMINI_API_KEY` | `.dev.vars` locally; `npx wrangler secret put GEMINI_API_KEY` in production | Your Google Gemini API key, for Ask Darling. Use a key from a Google AI Studio project with billing turned off, so the free tier's limits cap any cost. |
| `GEMINI_MODEL` | `vars` in `wrangler.jsonc` | Which Gemini model Ask Darling uses. |

> 🔒 Keep secrets in `.dev.vars` (Git ignores it) or in Worker secrets. Never put them in `wrangler.jsonc` or the React code.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Set up the local database, then run the app and the API locally |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serve the production build locally in the Workers runtime |
| `npm run deploy` | Build, add any new database tables on Cloudflare, and deploy from your machine |
| `npm test` | Run the Worker tests |
| `npm run typecheck` | Type-check the Worker |
| `npm run lint` | Run ESLint on the app |

---

## ✦ Contributors

<div align="center">

**Jade Huynh** ♡ **Elisa Owens** ♡ **Ericka Tyndall**

</div>

---

## ✦ Acknowledgments

With love to the 90s rom-com wardrobes, glossy fashion magazines, old desktop computers and paper-doll dress-up games that inspired Outfit Darling's look and feel. ✧

<div align="center">
<sub>made with ♡ and a lot of outfit changes</sub>
</div>
