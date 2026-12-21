import { describe, expect, it, vi } from 'vitest';
import { getForecast, parseForecastRequest, weatherLabel } from './weather';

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
