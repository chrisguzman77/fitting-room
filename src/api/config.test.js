import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflineError, apiFetch, onOffline, onOnline, onSignedOut } from './config';

afterEach(() => {
  vi.unstubAllGlobals();
  onSignedOut(() => {});
  onOffline(() => {});
  onOnline(() => {});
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

  it('turns a network failure into an OfflineError and calls the offline handler', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Load failed'); }));
    const offline = vi.fn();
    const online = vi.fn();
    onOffline(offline);
    onOnline(online);

    const error = await apiFetch('/api/closet').catch((caught) => caught);

    expect(error).toBeInstanceOf(OfflineError);
    expect(error.offline).toBe(true);
    expect(error.message).toBe("You're offline. Connect to make changes.");
    expect(offline).toHaveBeenCalledTimes(1);
    expect(online).not.toHaveBeenCalled();
  });

  it('passes other failures through, like an abort, without calling either handler', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    vi.stubGlobal('fetch', vi.fn(async () => { throw abort; }));
    const offline = vi.fn();
    const online = vi.fn();
    onOffline(offline);
    onOnline(online);

    await expect(apiFetch('/api/closet')).rejects.toBe(abort);
    expect(offline).not.toHaveBeenCalled();
    expect(online).not.toHaveBeenCalled();
  });

  it.each([200, 401, 500])('calls the online handler for any answer from the server (%i)', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    const offline = vi.fn();
    const online = vi.fn();
    onOffline(offline);
    onOnline(online);

    await apiFetch('/api/closet');

    expect(online).toHaveBeenCalledTimes(1);
    expect(offline).not.toHaveBeenCalled();
  });
});
