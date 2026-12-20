import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, onSignedOut } from './config';

afterEach(() => {
  vi.unstubAllGlobals();
  onSignedOut(() => {});
});

describe('apiFetch', () => {
  it('calls the signed-out handler on a 401, and still returns the response', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const handler = vi.fn();
    onSignedOut(handler);

    const response = await apiFetch('/api/outfit', { method: 'POST' });

    expect(response.status).toBe(401);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/outfit', { credentials: 'same-origin', method: 'POST' });
  });

  it.each([200, 400, 403, 429, 500])('leaves a %i alone', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    const handler = vi.fn();
    onSignedOut(handler);
    await apiFetch('/api/weather');
    expect(handler).not.toHaveBeenCalled();
  });
});
