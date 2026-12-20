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
