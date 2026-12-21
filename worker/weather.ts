// The day's forecast from Open-Meteo (no key needed), plus the word the outfit picker understands.
import { logError } from './log';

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

const DECIMAL = /^-?\d{1,3}(\.\d{1,10})?$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// One plain decimal number in range, rounded to 4 places (about 10 m). A comma list would ask
// Open-Meteo for many places in one call, so anything but a single number is refused.
function parseCoordinate(text: string, limit: number): number | null {
  if (!DECIMAL.test(text)) return null;
  const value = Number(Number(text).toFixed(4));
  return Math.abs(value) <= limit ? value : null;
}

// Real calendar day like "2026-10-24" ("2026-02-31" isn't one).
function isRealDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

export interface ForecastRequest {
  lat: number;
  lon: number;
  date?: string;
}

// Check the raw query values from the URL. Returns null when any of them is unusable.
export function parseForecastRequest(lat: string, lon: string, date?: string): ForecastRequest | null {
  const parsedLat = parseCoordinate(lat, 90);
  const parsedLon = parseCoordinate(lon, 180);
  if (parsedLat === null || parsedLon === null) return null;
  if (date === undefined || date === '') return { lat: parsedLat, lon: parsedLon };
  return isRealDate(date) ? { lat: parsedLat, lon: parsedLon, date } : null;
}

// date is optional, like "2026-10-24". No date means today.
export async function getForecast(lat: number, lon: number, date?: string): Promise<Forecast> {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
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
    const body = await response.text().catch(() => '');
    console.error(`Open-Meteo error: ${response.status} ${body.slice(0, 300)}`);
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
