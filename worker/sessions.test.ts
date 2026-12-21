import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from './index';
import { addSignedInUser, SAME_ORIGIN, SIGNED_IN, TEST_USER, testEnv, type TestEnv } from './test-helpers';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20, 12);
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const rows = (env: TestEnv, sql: string) => env.DB.sqlite.prepare(sql).all();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('requiring sign-in', () => {
  const locked: [string, string][] = [
    ['GET', '/api/me'],
    ['DELETE', '/api/me'],
    ['POST', '/api/outfit'],
    ['POST', '/api/recommend-outfit'],
    ['POST', '/api/remove-background'],
    ['GET', '/api/weather?lat=1&lon=2'],
    ['GET', '/api/nope'],
    // Only /api/health itself and paths under /api/auth/ are open.
    ['GET', '/api/auth'],
    ['GET', '/api/authx'],
    ['GET', '/api/health/'],
  ];

  it.each(locked)('%s %s answers 401 without a session', async (method, path) => {
    const res = await app.request(path, { method }, testEnv());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Please sign in.' });
  });

  it('refuses an unknown session token', async () => {
    const res = await app.request('/api/me', { headers: { Cookie: 'session=not-a-session' } }, testEnv());
    expect(res.status).toBe(401);
  });

  it('refuses an expired session', async () => {
    const env = testEnv();
    addSignedInUser(env.DB, { id: 'user-old', name: 'Old' }, 'old-token', NOW - 1);
    const res = await app.request('/api/me', { headers: { Cookie: 'session=old-token' } }, env);
    expect(res.status).toBe(401);
  });

  it('keeps the health check and the sign-in routes open', async () => {
    const env = testEnv();
    expect((await app.request('/api/health', {}, env)).status).toBe(200);
    expect((await app.request('/api/auth/logout', { method: 'POST', headers: SAME_ORIGIN }, env)).status).toBe(200);
  });
});

describe('GET /api/me', () => {
  it('returns the signed-in user', async () => {
    const res = await app.request('/api/me', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: TEST_USER });
  });

  it('moves the expiry a year ahead when the session was renewed more than a day ago', async () => {
    const env = testEnv();
    addSignedInUser(env.DB, { id: 'user-2', name: 'Bea' }, 'bea-token', NOW + 300 * DAY);

    const res = await app.request('/api/me', { headers: { Cookie: 'session=bea-token' } }, env);

    expect(res.status).toBe(200);
    expect(rows(env, "SELECT expires_at FROM sessions WHERE user_id = 'user-2'")).toEqual([{ expires_at: NOW + 365 * DAY }]);
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('session=bea-token');
    expect(cookie).toContain('Max-Age=31536000');
  });

  it('leaves a session renewed less than a day ago alone', async () => {
    const env = testEnv();
    const expiresAt = NOW + 365 * DAY - 60 * 60 * 1000;
    addSignedInUser(env.DB, { id: 'user-2', name: 'Bea' }, 'bea-token', expiresAt);

    const res = await app.request('/api/me', { headers: { Cookie: 'session=bea-token' } }, env);

    expect(rows(env, "SELECT expires_at FROM sessions WHERE user_id = 'user-2'")).toEqual([{ expires_at: expiresAt }]);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });
});

describe('POST /api/auth/logout', () => {
  it('deletes this session and clears the cookie', async () => {
    const env = testEnv();

    const res = await app.request('/api/auth/logout', { method: 'POST', headers: { ...SIGNED_IN, ...SAME_ORIGIN } }, env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ signedOut: true });
    expect(rows(env, 'SELECT * FROM sessions')).toEqual([]);
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toMatch(/^session=;/);
    expect(cookie).toContain('Max-Age=0');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Secure');
    expect((await app.request('/api/me', { headers: SIGNED_IN }, env)).status).toBe(401);
  });

  it('marks the cleared cookie Secure on https', async () => {
    const res = await app.request('https://outfitdarling.com/api/auth/logout', { method: 'POST', headers: { Origin: 'https://outfitdarling.com' } }, testEnv());
    expect(res.headers.get('Set-Cookie')).toContain('Secure');
  });

  it('works when already signed out, and leaves other sessions alone', async () => {
    const env = testEnv();
    const res = await app.request('/api/auth/logout', { method: 'POST', headers: SAME_ORIGIN }, env);
    expect(res.status).toBe(200);
    expect(rows(env, 'SELECT token_hash FROM sessions')).toEqual([{ token_hash: hash('test-session-token') }]);
  });
});

describe('DELETE /api/me', () => {
  it('deletes the user with their passkeys and sessions, and nobody else', async () => {
    const env = testEnv();
    addSignedInUser(env.DB, { id: 'user-2', name: 'Bea' }, 'bea-token');
    const addPasskey = env.DB.sqlite.prepare(
      'INSERT INTO passkeys (id, user_id, public_key, counter, created_at) VALUES (?, ?, ?, 0, ?)',
    );
    addPasskey.run('key-test', TEST_USER.id, new Uint8Array([1]), NOW);
    addPasskey.run('key-bea', 'user-2', new Uint8Array([2]), NOW);

    const res = await app.request('/api/me', { method: 'DELETE', headers: { ...SIGNED_IN, ...SAME_ORIGIN } }, env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(rows(env, 'SELECT id FROM users')).toEqual([{ id: 'user-2' }]);
    expect(rows(env, 'SELECT id FROM passkeys')).toEqual([{ id: 'key-bea' }]);
    expect(rows(env, 'SELECT token_hash FROM sessions')).toEqual([{ token_hash: hash('bea-token') }]);
    expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });
});
