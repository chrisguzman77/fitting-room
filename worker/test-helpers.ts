import type { Bindings } from './index';
import { createTestDb } from './test-d1';

// Fake Cloudflare bindings so tests can call the Hono app directly in Node.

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

export function testEnv(overrides: Partial<Bindings> = {}): Bindings {
  return {
    IMAGES: {} as ImagesBinding,
    LIMITER: rateLimiter(true),
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-test',
    DB: createTestDb(),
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
