import type { Bindings } from './index';

// Fake Cloudflare bindings so tests can call the Hono app directly in Node.

export function rateLimiter(success: boolean): RateLimit {
  return { limit: async () => ({ success }) };
}

export function testEnv(overrides: Partial<Bindings> = {}): Bindings {
  return {
    IMAGES: {} as ImagesBinding,
    LIMITER: rateLimiter(true),
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-test',
    ...overrides,
  };
}

export function postJson(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
    body: JSON.stringify(body),
  };
}
