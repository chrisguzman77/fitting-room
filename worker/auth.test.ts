import { createHash } from 'node:crypto';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Only the library's two checks of the browser's signed answer are faked. Everything else is real.
vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyRegistrationResponse: vi.fn(),
  verifyAuthenticationResponse: vi.fn(),
}));

import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { app } from './index';
import { rateLimiter, testEnv, type TestEnv } from './test-helpers';

const NOW = Date.UTC(2026, 11, 20, 12);
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const PUBLIC_KEY = new Uint8Array([1, 2, 3, 4]);
const TOO_SLOW = 'That took too long. Please try again.';
const FAILED = "Face ID sign-in didn't work. Please try again.";
const BAD_NAME = 'Please enter a name (up to 40 characters).';
const GONE = "This passkey's account no longer exists.";

type Options = {
  challenge: string;
  rp?: { id: string; name: string };
  user?: { id: string; name: string };
  allowCredentials?: unknown[];
  [key: string]: unknown;
};

function post(env: TestEnv, path: string, body: object = {}, origin = 'http://localhost') {
  return app.request(
    `${origin}${path}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
      body: JSON.stringify(body),
    },
    env,
  );
}

async function optionsFor(env: TestEnv, kind: 'register' | 'login', origin?: string): Promise<Options> {
  const res = await post(env, `/api/auth/${kind}/options`, {}, origin);
  return ((await res.json()) as { options: Options }).options;
}

// What the browser sends back after Face ID. The library's checks are mocked, so only the
// challenge inside clientDataJSON, the passkey id and the user handle matter.
function browserAnswer(challenge: string, { id = 'cred-1', userHandle }: { id?: string; userHandle?: string } = {}) {
  return {
    id,
    rawId: id,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: isoBase64URL.fromUTF8String(JSON.stringify({ type: 'webauthn.get', challenge, origin: 'http://localhost' })),
      attestationObject: 'AA',
      authenticatorData: 'AA',
      signature: 'AA',
      ...(userHandle ? { userHandle } : {}),
    },
  };
}

function registrationPasses(id = 'cred-1') {
  vi.mocked(verifyRegistrationResponse).mockResolvedValue({
    verified: true,
    registrationInfo: { credential: { id, publicKey: PUBLIC_KEY, counter: 0, transports: ['internal', 'hybrid'] } },
  } as never);
}

function authenticationPasses(newCounter = 7) {
  vi.mocked(verifyAuthenticationResponse).mockResolvedValue({ verified: true, authenticationInfo: { newCounter } } as never);
}

// Create an account through the real routes.
async function register(env: TestEnv, name = 'Ana', origin?: string) {
  registrationPasses();
  const options = await optionsFor(env, 'register', origin);
  const res = await post(env, '/api/auth/register/verify', { name, response: browserAnswer(options.challenge) }, origin);
  return { res, options, userId: options.user!.id };
}

const rows = (env: TestEnv, sql: string) => env.DB.sqlite.prepare(sql).all();
const sessionToken = (res: Response) => /session=([0-9a-f]{64});/.exec(res.headers.get('Set-Cookie') ?? '')?.[1];

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('POST /api/auth/register/options', () => {
  it('asks for a passkey that needs Face ID, and saves the challenge for 5 minutes', async () => {
    const env = testEnv();
    const options = await optionsFor(env, 'register');
    expect(options).toMatchObject({
      rp: { name: 'Outfit Darling', id: 'localhost' },
      user: { name: 'Outfit Darling' },
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    expect(rows(env, 'SELECT * FROM challenges')).toEqual([
      { challenge: options.challenge, purpose: 'register', user_id: options.user!.id, expires_at: NOW + 5 * 60 * 1000 },
    ]);
  });

  it('gives each new account its own 16-byte id', async () => {
    const env = testEnv();
    const first = await optionsFor(env, 'register');
    const second = await optionsFor(env, 'register');
    expect(first.user!.id).not.toBe(second.user!.id);
    expect(isoBase64URL.toBuffer(first.user!.id)).toHaveLength(16);
  });

  it("uses the request's host as the passkey domain", async () => {
    const options = await optionsFor(testEnv(), 'register', 'https://outfitdarling.com');
    expect(options.rp!.id).toBe('outfitdarling.com');
  });

  it('deletes expired challenges first', async () => {
    const env = testEnv();
    env.DB.sqlite
      .prepare("INSERT INTO challenges (challenge, purpose, user_id, expires_at) VALUES ('old', 'login', NULL, ?)")
      .run(NOW - 1);
    await optionsFor(env, 'register');
    expect(rows(env, "SELECT challenge FROM challenges WHERE challenge = 'old'")).toEqual([]);
  });
});

describe('POST /api/auth/login/options', () => {
  it('lets the phone offer any of its passkeys, and saves the challenge for 5 minutes', async () => {
    const env = testEnv();
    const options = await optionsFor(env, 'login');
    expect(options).toMatchObject({ rpId: 'localhost', userVerification: 'required' });
    expect(options.allowCredentials ?? []).toEqual([]);
    expect(rows(env, 'SELECT * FROM challenges')).toEqual([
      { challenge: options.challenge, purpose: 'login', user_id: null, expires_at: NOW + 5 * 60 * 1000 },
    ]);
  });
});

describe('POST /api/auth/register/verify', () => {
  it('creates the account and its passkey, and signs in', async () => {
    const env = testEnv();
    const { res, options, userId } = await register(env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: userId, name: 'Ana' } });
    expect(verifyRegistrationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: options.challenge,
        expectedOrigin: 'http://localhost',
        expectedRPID: 'localhost',
        requireUserVerification: true,
      }),
    );
    expect(rows(env, `SELECT * FROM users WHERE id = '${userId}'`)).toEqual([{ id: userId, name: 'Ana', created_at: NOW }]);
    expect(rows(env, 'SELECT * FROM passkeys')).toEqual([
      {
        id: 'cred-1',
        user_id: userId,
        public_key: PUBLIC_KEY,
        counter: 0,
        transports: '["internal","hybrid"]',
        created_at: NOW,
        last_used_at: null,
      },
    ]);
    const token = sessionToken(res);
    expect(token).toBeDefined();
    expect(rows(env, `SELECT token_hash, expires_at FROM sessions WHERE user_id = '${userId}'`)).toEqual([
      { token_hash: createHash('sha256').update(token!).digest('hex'), expires_at: NOW + YEAR_MS },
    ]);
  });

  it('trims the name', async () => {
    const { res } = await register(testEnv(), '  Ana  ');
    expect(((await res.json()) as { user: { name: string } }).user.name).toBe('Ana');
  });

  it('accepts a 40-character name', async () => {
    const { res } = await register(testEnv(), 'x'.repeat(40));
    expect(res.status).toBe(200);
  });

  it.each([
    ['an empty name', '   '],
    ['a 41-character name', 'x'.repeat(41)],
    ['a missing name', undefined],
  ])('refuses %s without using up the challenge', async (_label, name) => {
    const env = testEnv();
    registrationPasses();
    const options = await optionsFor(env, 'register');

    const res = await post(env, '/api/auth/register/verify', { name, response: browserAnswer(options.challenge) });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: BAD_NAME });
    expect(rows(env, 'SELECT challenge FROM challenges')).toEqual([{ challenge: options.challenge }]);
    expect(verifyRegistrationResponse).not.toHaveBeenCalled();
  });

  it('refuses a challenge the second time', async () => {
    const env = testEnv();
    const { options } = await register(env);
    const again = await post(env, '/api/auth/register/verify', {
      name: 'Ana',
      response: browserAnswer(options.challenge, { id: 'cred-2' }),
    });
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: TOO_SLOW });
  });

  it('refuses a challenge after 5 minutes, and deletes it', async () => {
    const env = testEnv();
    registrationPasses();
    const options = await optionsFor(env, 'register');
    vi.setSystemTime(NOW + 5 * 60 * 1000 + 1);

    const res = await post(env, '/api/auth/register/verify', { name: 'Ana', response: browserAnswer(options.challenge) });

    expect(await res.json()).toEqual({ error: TOO_SLOW });
    expect(rows(env, 'SELECT * FROM challenges')).toEqual([]);
  });

  it('refuses a sign-in challenge', async () => {
    const env = testEnv();
    registrationPasses();
    const options = await optionsFor(env, 'login');
    const res = await post(env, '/api/auth/register/verify', { name: 'Ana', response: browserAnswer(options.challenge) });
    expect(await res.json()).toEqual({ error: TOO_SLOW });
  });

  it('refuses an answer without a readable challenge', async () => {
    const res = await post(testEnv(), '/api/auth/register/verify', { name: 'Ana', response: { id: 'x' } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: TOO_SLOW });
  });

  it.each([
    ['says no', () => vi.mocked(verifyRegistrationResponse).mockResolvedValue({ verified: false } as never)],
    ['throws', () => vi.mocked(verifyRegistrationResponse).mockRejectedValue(new Error('bad signature'))],
  ])('creates nothing when the passkey check %s', async (_label, fail) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = testEnv();
    const options = await optionsFor(env, 'register');
    fail();

    const res = await post(env, '/api/auth/register/verify', { name: 'Ana', response: browserAnswer(options.challenge) });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: FAILED });
    expect(rows(env, 'SELECT id FROM users')).toEqual([{ id: 'user-test' }]);
    expect(rows(env, 'SELECT * FROM passkeys')).toEqual([]);
  });
});

describe('POST /api/auth/login/verify', () => {
  async function signIn(env: TestEnv, answer: (challenge: string) => object) {
    const options = await optionsFor(env, 'login');
    return { options, res: await post(env, '/api/auth/login/verify', { response: answer(options.challenge) }) };
  }

  it('signs in with a saved passkey and saves its counter', async () => {
    const env = testEnv();
    const { userId } = await register(env);
    vi.setSystemTime(NOW + 1000);
    authenticationPasses(7);

    const { options, res } = await signIn(env, (challenge) => browserAnswer(challenge, { userHandle: userId }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: userId, name: 'Ana' } });
    expect(verifyAuthenticationResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedChallenge: options.challenge,
        expectedOrigin: 'http://localhost',
        expectedRPID: 'localhost',
        requireUserVerification: true,
        credential: { id: 'cred-1', publicKey: PUBLIC_KEY, counter: 0, transports: ['internal', 'hybrid'] },
      }),
    );
    expect(rows(env, 'SELECT counter, last_used_at FROM passkeys')).toEqual([{ counter: 7, last_used_at: NOW + 1000 }]);
    expect(sessionToken(res)).toBeDefined();
  });

  it('signs in when the phone sends no user handle', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const { res } = await signIn(env, (challenge) => browserAnswer(challenge));
    expect(res.status).toBe(200);
  });

  it("says so when the passkey's account no longer exists", async () => {
    const { res } = await signIn(testEnv(), (challenge) => browserAnswer(challenge, { id: 'unknown-key' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: GONE, unknownCredential: true });
  });

  it('refuses a passkey answering for another account', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const { res } = await signIn(env, (challenge) => browserAnswer(challenge, { userHandle: 'someone-else' }));
    expect(await res.json()).toEqual({ error: FAILED });
    expect(verifyAuthenticationResponse).not.toHaveBeenCalled();
  });

  it('refuses a challenge the second time', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const { options } = await signIn(env, (challenge) => browserAnswer(challenge));
    const again = await post(env, '/api/auth/login/verify', { response: browserAnswer(options.challenge) });
    expect(await again.json()).toEqual({ error: TOO_SLOW });
  });

  it('refuses a sign-up challenge', async () => {
    const env = testEnv();
    await register(env);
    authenticationPasses();
    const options = await optionsFor(env, 'register');
    const res = await post(env, '/api/auth/login/verify', { response: browserAnswer(options.challenge) });
    expect(await res.json()).toEqual({ error: TOO_SLOW });
  });

  it('keeps the counter and signs nobody in when the passkey check says no', async () => {
    const env = testEnv();
    await register(env);
    vi.mocked(verifyAuthenticationResponse).mockResolvedValue({ verified: false, authenticationInfo: { newCounter: 9 } } as never);

    const { res } = await signIn(env, (challenge) => browserAnswer(challenge));

    expect(await res.json()).toEqual({ error: FAILED });
    expect(rows(env, 'SELECT counter FROM passkeys')).toEqual([{ counter: 0 }]);
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });
});

describe('the session cookie', () => {
  it('is HttpOnly, SameSite=Lax and a year long, without Secure on http', async () => {
    const { res } = await register(testEnv());
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('Max-Age=31536000');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toContain('Secure');
  });

  it('is Secure on https', async () => {
    const { res } = await register(testEnv(), 'Ana', 'https://outfitdarling.com');
    expect(res.headers.get('Set-Cookie')).toContain('Secure');
  });

  it('signs in for real: GET /api/me knows the new account', async () => {
    const env = testEnv();
    const { res, userId } = await register(env);
    const me = await app.request('/api/me', { headers: { Cookie: `session=${sessionToken(res)}` } }, env);
    expect(await me.json()).toEqual({ user: { id: userId, name: 'Ana' } });
  });
});

describe('rate limits on sign-in', () => {
  it('count sign-up and sign-in per IP', async () => {
    const limiter = rateLimiter(true);
    const env = testEnv({ LIMITER: limiter });
    await optionsFor(env, 'register');
    await optionsFor(env, 'login');
    expect(limiter.keys).toEqual(['/api/auth/register/options:203.0.113.7', '/api/auth/login/options:203.0.113.7']);
  });

  it('answer 429 when the limit is reached', async () => {
    const res = await post(testEnv({ LIMITER: rateLimiter(false) }), '/api/auth/login/options');
    expect(res.status).toBe(429);
  });

  it('never limit sign-out', async () => {
    const limiter = rateLimiter(true);
    await post(testEnv({ LIMITER: limiter }), '/api/auth/logout');
    expect(limiter.keys).toEqual([]);
  });
});
