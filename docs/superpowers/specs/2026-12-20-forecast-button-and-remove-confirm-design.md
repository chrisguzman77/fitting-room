# Forecast button (Style Me + My Week) and Remove confirmation (My Closet)

Approved 2026-12-20 from browser mockups. Two independent pieces.

## 1. Forecast

The forecast stays a button on both pages, so the browser only asks for the location when the person taps it.

### Server (`worker/weather.ts`, `worker/index.ts`)

- Both weather answers gain a `condition` for the icon, from Open-Meteo's daily `weather_code` (WMO):
  `0, 1 → 'clear'`, `2 → 'partly-cloudy'`, `3 → 'cloudy'`, `45, 48 → 'fog'`, `51–67, 80–82 → 'rain'`,
  `71–77, 85, 86 → 'snow'`, `95–99 → 'storm'`, anything else or missing → `'cloudy'`.
  `Forecast` becomes `{ date, high, low, rainChance, weather, condition }`.
- New route `GET /api/weather/week?lat=&lon=&start=YYYY-MM-DD` returns `{ days: Forecast[] }` for 7 days
  (`start_date = start`, `end_date = start + 6`), from **one** Open-Meteo call.
  - Same checks as `/api/weather`: `lat`, `lon` and `start` all required and valid (reuse `parseForecastRequest`).
  - Same `rateLimit` (10 per minute per account; the key includes the path).
  - Days Open-Meteo returns with a null high or low are left out (past the forecast horizon).
  - Same error answers as `/api/weather` (400 for bad input, 502 `ForecastUnavailableError`, 500 otherwise).
- `/api/weather` keeps its contract, plus `condition`.

### Client

- `src/api/weather.js` (new) holds what StyleMe does today, for both pages:
  - `getPosition()`: geolocation promise, `{ timeout: 10000, maximumAge: 600000 }`.
  - `fetchForecast(date)` → `/api/weather`, `fetchWeekForecast(start)` → `/api/weather/week`.
    Both send `toFixed(2)` coordinates, as today.
  - `forecastErrorMessage(error)`: location denied (code 1) → "Location is turned off, so Darling can't check
    the forecast. Just describe the weather instead ♡"; a server message → that message; otherwise
    "Couldn't get the forecast. Try again in a moment ♡".
  - `conditionIcon(condition)`: clear ☀️, partly-cloudy ⛅, cloudy ☁️, fog 🌫️, rain 🌧️, snow ❄️, storm ⛈️
    (unknown → ☁️).
- **Style Me (option C1):** a new `ForecastWindow` (`src/components/ForecastWindow.jsx` + `.css`) renders as
  its own small retro window **above** the dressing room window, outside it.
  - Title bar "☁️ forecast" with the same `WindowControls` decoration as the other windows.
  - Before checking: the date input (today … today + 14, defaulting to the My Week day being built for, as
    today) and a "📍 Check forecast" chip. Out-of-range date → the existing "Forecasts only go about two weeks
    ahead" hint, and the button is disabled.
  - After checking: a chip "☀️ Today · 61° / 44°F · 5% rain" with × to clear it (the label uses
    `relativeDayLabel`, as today).
  - Its errors show inside this window (role="alert"), no longer under Ask Darling.
  - StyleMe keeps `forecastDate` and `forecast` state, and Generate outfit and Ask Darling use `forecast`
    exactly as today. The old `.dr-forecast` block and its CSS leave the Ask Darling form.
  - Not shown on the empty-closet screen.
- **My Week:** a "📍 Show forecast" chip, right-aligned just above the seven day cards.
  - Tap → location → one `fetchWeekForecast(today)` call → "Checking…" while it runs.
  - Each day card shows `icon`, the high (bold) and the low (muted) under the date, inside the existing
    `.day-card-jump` button. Its aria-label adds e.g. ", 58° / 42°F, 20% rain".
  - Each corkboard day gets a line under its heading: "🌧️ 52° / 45°F · 80% rain".
  - The chip then reads "Hide forecast"; hiding keeps the data, and showing again refetches only if the week
    now starts on a different day (after midnight). Days without data show nothing.
  - Errors show under the chip (role="alert").
  - Before the tap, My Week looks exactly as it does today, plus the chip.
- Forecast state stays inside each page, as today (switching tabs clears it).

## 2. Remove confirmation in My Closet

- The Remove button no longer deletes. It opens a `RetroModal` titled "♡ Remove this piece?" showing the photo
  (or 👗), the name, and: "**{name}** leaves your closet for good. Saved looks and plans that use it will show it
  as removed."
- Buttons: "Yes, remove" (`od-primary-btn`) and "Keep it" (`od-secondary-btn`). While removing, "Removing…" and
  both disabled. On failure, the error shows inside the pop-up and it stays open; on success it closes.
- Escape and a click outside close it, as with every RetroModal.

## Testing

- Worker: `condition` mapping; the week route (valid request, 7 days from one fetch, nulls dropped, bad input
  400, rate limit 429, Open-Meteo failure 502).
- Front end (Node unit tests): `conditionIcon`, `forecastErrorMessage`.
- Headless Chrome e2e with a fake geolocation: Style Me forecast window check/clear; My Week show/hide with the
  day cards and corkboard lines; closet Remove → Keep it keeps the piece, Yes, remove deletes it.

`src/pages/StyleMe.jsx`, `MyWeek.jsx` and `MyCloset.jsx` use CRLF line endings; keep them CRLF.
