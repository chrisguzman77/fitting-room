import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conditionIcon, fetchForecast, fetchWeekForecast, forecastErrorMessage, getPosition } from './weather';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('conditionIcon', () => {
  it('picks an emoji for each condition and falls back to cloud', () => {
    expect(conditionIcon('clear')).toBe('☀️');
    expect(conditionIcon('partly-cloudy')).toBe('⛅');
    expect(conditionIcon('cloudy')).toBe('☁️');
    expect(conditionIcon('fog')).toBe('🌫️');
    expect(conditionIcon('rain')).toBe('🌧️');
    expect(conditionIcon('snow')).toBe('❄️');
    expect(conditionIcon('storm')).toBe('⛈️');
    expect(conditionIcon('mystery')).toBe('☁️');
    expect(conditionIcon(undefined)).toBe('☁️');
  });
});

describe('forecastErrorMessage', () => {
  it('explains a denied location', () => {
    expect(forecastErrorMessage({ code: 1 })).toBe(
      "Location is turned off, so Darling can't check the forecast. Just describe the weather instead ♡"
    );
  });

  it('shows a server message as is', () => {
    expect(forecastErrorMessage(new Error('Could not get the weather.'))).toBe('Could not get the weather.');
  });

  it('says the forecast needs a connection when offline', () => {
    const offline = Object.assign(new Error("You're offline. Connect to make changes."), { offline: true });
    expect(forecastErrorMessage(offline)).toBe("You're offline, so the forecast can't load. Try again once you're connected ♡");
  });

  it('falls back to a generic message', () => {
    const fallback = "Couldn't get the forecast. Try again in a moment ♡";
    expect(forecastErrorMessage({ code: 2, message: 'position unavailable' })).toBe(fallback);
    expect(forecastErrorMessage(new Error(''))).toBe(fallback);
    expect(forecastErrorMessage(undefined)).toBe(fallback);
  });
});

describe('getPosition', () => {
  it('asks the browser with the 10 second timeout and 10 minute cache', async () => {
    const getCurrentPosition = vi.fn((resolve) => resolve({ coords: { latitude: 1, longitude: 2 } }));
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
    await expect(getPosition()).resolves.toEqual({ coords: { latitude: 1, longitude: 2 } });
    expect(getCurrentPosition.mock.calls[0][2]).toEqual({ timeout: 10000, maximumAge: 600000 });
  });

  it('rejects with a message when the browser cannot share a location', async () => {
    vi.stubGlobal('navigator', {});
    await expect(getPosition()).rejects.toThrow("This browser can't share your location, so the forecast isn't available ♡");
  });
});

describe('fetching forecasts', () => {
  beforeEach(() => {
    const position = { coords: { latitude: 40.7128, longitude: -74.006 } };
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: (resolve) => resolve(position) } });
  });

  it('fetchForecast asks for the location, then sends two-decimal coordinates and the date', async () => {
    const fetchMock = vi.fn(async () => Response.json({ date: '2026-12-24', high: 60 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchForecast('2026-12-24')).resolves.toEqual({ date: '2026-12-24', high: 60 });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/weather?lat=40.71&lon=-74.01&date=2026-12-24');
  });

  it('fetchWeekForecast returns the days', async () => {
    const fetchMock = vi.fn(async () => Response.json({ days: [{ date: '2026-12-24' }] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchWeekForecast('2026-12-24')).resolves.toEqual([{ date: '2026-12-24' }]);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/weather/week?lat=40.71&lon=-74.01&start=2026-12-24');
  });

  it('throws the server message on an error answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Nope.' }, { status: 502 })));
    await expect(fetchForecast('2026-12-24')).rejects.toThrow('Nope.');
    await expect(fetchWeekForecast('2026-12-24')).rejects.toThrow('Nope.');
  });

  it('gives the generic message when an error answer is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
    const error = await fetchForecast('2026-12-24').catch((caught) => caught);
    expect(forecastErrorMessage(error)).toBe("Couldn't get the forecast. Try again in a moment ♡");
  });
});
