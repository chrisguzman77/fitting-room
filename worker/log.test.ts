import { afterEach, describe, expect, it, vi } from 'vitest';
import { logError } from './log';

describe('logError', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs a label, the error name and a short message, never the object', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = Object.assign(new TypeError('x'.repeat(500)), { request: { secret: 'private' } });
    logError('Thing failed:', error);
    expect(spy).toHaveBeenCalledTimes(1);
    const args = spy.mock.calls[0];
    expect(args).toHaveLength(1);
    expect(args[0]).toBe(`Thing failed: TypeError: ${'x'.repeat(300)}`);
  });
});
