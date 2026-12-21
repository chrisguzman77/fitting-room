import { apiFetch } from './config';

const ICONS = {
  clear: '☀️',
  'partly-cloudy': '⛅',
  cloudy: '☁️',
  fog: '🌫️',
  rain: '🌧️',
  snow: '❄️',
  storm: '⛈️',
};

export function conditionIcon(condition) {
  return ICONS[condition] || ICONS.cloudy;
}

// The browser asks the person for their location when this runs, so call it from a tap.
export function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This browser can't share your location, so the forecast isn't available ♡"));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 10000, maximumAge: 600000 });
  });
}

// Two decimals (about 1 km) is plenty for a forecast.
async function getJson(path, params) {
  const position = await getPosition();
  const query = new URLSearchParams({
    lat: position.coords.latitude.toFixed(2),
    lon: position.coords.longitude.toFixed(2),
    ...params,
  });
  const response = await apiFetch(`${path}?${query}`);
  // An error page that isn't JSON should still end in the generic message.
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error);
  return data;
}

// One day's forecast, like { date, high, low, rainChance, weather, condition }.
export function fetchForecast(date) {
  return getJson('/api/weather', { date });
}

// Seven days starting at start.
export async function fetchWeekForecast(start) {
  return (await getJson('/api/weather/week', { start })).days;
}

// Plain words for whatever went wrong getting a forecast.
export function forecastErrorMessage(error) {
  if (error?.code === 1) {
    return "Location is turned off, so Darling can't check the forecast. Just describe the weather instead ♡";
  }
  if (error?.offline) return "You're offline, so the forecast can't load. Try again once you're connected ♡";
  if (error?.message && !error.code) return error.message;
  return "Couldn't get the forecast. Try again in a moment ♡";
}
