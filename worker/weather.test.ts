import { describe, expect, it } from 'vitest';
import { weatherLabel } from './weather';

describe('weatherLabel', () => {
  it('uses 80°F and 60°F as the cut-offs', () => {
    expect(weatherLabel(80)).toBe('hot');
    expect(weatherLabel(79.9)).toBe('mild');
    expect(weatherLabel(60)).toBe('mild');
    expect(weatherLabel(59.9)).toBe('cold');
  });
});
