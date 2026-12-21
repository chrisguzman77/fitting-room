import { createHash } from 'node:crypto';
import type { Bindings } from './index';
import { createTestDb, type TestDb } from './test-d1';

// Fake Cloudflare bindings so tests can call the Hono app directly in Node.

// Every test env starts with one signed-in user. Requests send SIGNED_IN to act as them.
export const TEST_USER = { id: 'user-test', name: 'Test' };
export const TEST_SESSION_TOKEN = 'test-session-token';
export const SIGNED_IN = { Cookie: `session=${TEST_SESSION_TOKEN}` };
// csrf() wants form posts and body-less writes to come from the app's own address.
export const SAME_ORIGIN = { Origin: 'http://localhost' };
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export type FakeKv = KVNamespace & { entries: Map<string, { value: Uint8Array; metadata: unknown }> };

export type TestEnv = Bindings & { DB: TestDb; PHOTOS: FakeKv };

// Save a user with a session whose cookie value is `token`.
export function addSignedInUser(
  db: TestDb,
  user: { id: string; name: string } = TEST_USER,
  token = TEST_SESSION_TOKEN,
  expiresAt = Date.now() + YEAR_MS,
): void {
  db.sqlite.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').run(user.id, user.name, Date.now());
  db.sqlite
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(createHash('sha256').update(token).digest('hex'), user.id, expiresAt, Date.now());
}

// Also records the key of every limit() call, so tests can check what the Worker rate limits by.
export function rateLimiter(success: boolean): RateLimit & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    limit: async (options) => {
      keys.push(options.key);
      return { success };
    },
  };
}

// A stand-in for a KV namespace, kept in a Map. getWithMetadata hands back a stream, as the Worker asks for.
export function fakeKv(): FakeKv {
  const entries: FakeKv['entries'] = new Map();
  const kv = {
    entries,
    async put(key: string, value: BodyInit, options?: { metadata?: unknown }) {
      entries.set(key, { value: new Uint8Array(await new Response(value).arrayBuffer()), metadata: options?.metadata ?? null });
    },
    async getWithMetadata(key: string) {
      const entry = entries.get(key);
      return { value: entry ? new Response(entry.value).body : null, metadata: entry?.metadata ?? null, cacheStatus: null };
    },
    async delete(key: string) {
      entries.delete(key);
    },
  };
  return kv as unknown as FakeKv;
}

export function testEnv(overrides: Partial<Bindings> = {}): TestEnv {
  const DB = createTestDb();
  addSignedInUser(DB);
  return {
    IMAGES: {} as ImagesBinding,
    LIMITER: rateLimiter(true),
    WRITE_LIMITER: rateLimiter(true),
    PHOTOS: fakeKv(),
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-test',
    DB,
    ...overrides,
  } as TestEnv;
}

export function postJson(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...SIGNED_IN },
    body: JSON.stringify(body),
  };
}

export interface FakeImagesCall {
  input: string;
  inputOptions: unknown;
  transform: unknown;
  output: unknown;
  imageOptions: unknown;
}

// A stand-in for the Images binding. It records what it was asked to do, then returns
// `result` as the image text, or throws `failure` when one is given.
export function fakeImages(result = 'Q1VUT1VU', failure?: unknown): { binding: ImagesBinding; calls: FakeImagesCall[] } {
  const calls: FakeImagesCall[] = [];
  const binding = {
    input(stream: ReadableStream<Uint8Array>, inputOptions?: unknown) {
      const call: FakeImagesCall = { input: '', inputOptions, transform: undefined, output: undefined, imageOptions: undefined };
      calls.push(call);
      const transformer = {
        transform(transform: unknown) {
          call.transform = transform;
          return transformer;
        },
        async output(output: unknown) {
          call.output = output;
          call.input = await new Response(stream).text();
          if (failure !== undefined) throw failure;
          return {
            image: (imageOptions?: unknown) => {
              call.imageOptions = imageOptions;
              return new Blob([result]).stream();
            },
            contentType: () => 'image/webp',
            response: () => new Response(result),
          };
        },
      };
      return transformer;
    },
  };
  return { binding: binding as unknown as ImagesBinding, calls };
}
