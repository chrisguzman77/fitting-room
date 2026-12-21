import { afterEach, describe, expect, it, vi } from 'vitest';
import { getForecast, getWeekForecast, parseForecastRequest, weatherCondition, weatherLabel } from './weather';

describe('weatherLabel', () => {
  it('uses 80°F and 60°F as the cut-offs', () => {
    expect(weatherLabel(80)).toBe('hot');
    expect(weatherLabel(79.9)).toBe('mild');
    expect(weatherLabel(60)).toBe('mild');
    expect(weatherLabel(59.9)).toBe('cold');
  });
});

describe('parseForecastRequest', () => {
  it('accepts plain decimals and an optional real date', () => {
    expect(parseForecastRequest('40.71', '-74.01', '2028-02-29')).toEqual({ lat: 40.71, lon: -74.01, date: '2028-02-29' });
    expect(parseForecastRequest('-90', '180')).toEqual({ lat: -90, lon: 180 });
  });

  it('refuses lists, odd formats, out-of-range values and fake dates', () => {
    for (const [lat, lon, date] of [
      ['1,2', '3'],
      ['90.1', '0'],
      ['0', '-180.5'],
      ['1e2', '0'],
      [' 1', '0'],
      ['0', '0', '2027-02-29'],
      ['0', '0', '24-12-2026'],
    ]) {
      expect(parseForecastRequest(lat, lon, date)).toBeNull();
    }
  });
});

describe('getForecast', () => {
  it('logs only the status and the first 300 characters of an Open-Meteo error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('y'.repeat(1000), { status: 400 })));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(getForecast(1, 2)).rejects.toThrow();
    expect(spy).toHaveBeenCalledWith(`Open-Meteo error: 400 ${'y'.repeat(300)}`);
    spy.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe('weatherCondition', () => {
  it('turns WMO weather codes into the icon words', () => {
    const expected: Record<string, number[]> = {
      clear: [0, 1],
      'partly-cloudy': [2],
      cloudy: [3],
      fog: [45, 48],
      rain: [51, 55, 61, 67, 80, 82],
      snow: [71, 77, 85, 86],
      storm: [95, 96, 99],
    };
    for (const [condition, codes] of Object.entries(expected)) {
      for (const code of codes) expect(weatherCondition(code)).toBe(condition);
    }
  });

  it('falls back to cloudy for unknown or missing codes', () => {
    expect(weatherCondition(4)).toBe('cloudy');
    expect(weatherCondition(undefined)).toBe('cloudy');
    expect(weatherCondition(null)).toBe('cloudy');
  });
});

describe('getWeekForecast', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for seven days in one call and leaves out days with no high or low', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        daily: {
          time: ['2026-12-30', '2026-12-31', '2027-01-01'],
          temperature_2m_max: [58, 40, null],
          temperature_2m_min: [42, null, null],
          precipitation_probability_max: [20, 10, null],
          weather_code: [61, 3, null],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const days = await getWeekForecast(1, 2, '2026-12-30');

    expect(days).toEqual([{ date: '2026-12-30', high: 58, low: 42, rainChance: 20, weather: 'cold', condition: 'rain' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchMock.mock.calls[0] as unknown as [URL])[0]));
    expect(url.searchParams.get('start_date')).toBe('2026-12-30');
    expect(url.searchParams.get('end_date')).toBe('2027-01-05');
    expect(url.searchParams.get('daily')).toContain('weather_code');
  });

  it('throws when Open-Meteo has no forecast', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 400 })));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(getWeekForecast(1, 2, '2026-12-30')).rejects.toThrow();
    spy.mockRestore();
  });
});
