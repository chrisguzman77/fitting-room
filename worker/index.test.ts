import { describe, expect, it } from 'vitest';
import app from './index';
import { postJson, testEnv } from './test-helpers';

describe('worker app', () => {
  it('reports health', async () => {
    const res = await app.request('/api/health', {}, testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', message: 'The Fitting Room backend is running!' });
  });

  it('answers unknown API paths with a JSON 404', async () => {
    const res = await app.request('/api/nope', {}, testEnv());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found.' });
  });

  it('refuses bodies over 15 MB', async () => {
    const res = await app.request(
      '/api/outfit',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(15 * 1024 * 1024 + 1) },
      testEnv(),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'That upload is too large.', retryable: false });
  });
});

describe('POST /api/outfit', () => {
  it('rejects an empty closet', async () => {
    const res = await app.request('/api/outfit', postJson({ closet: [] }), testEnv());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send a closet with at least one item.' });
  });

  it('returns an outfit built from the closet', async () => {
    const closet = [
      { id: 't1', category: 'top' },
      { id: 'b1', category: 'bottom' },
      { id: 's1', category: 'shoes' },
    ];
    const res = await app.request('/api/outfit', postJson({ closet, mode: 'separates' }), testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 'separates', top: closet[0], bottom: closet[1], dress: null, shoes: closet[2] });
  });
});
