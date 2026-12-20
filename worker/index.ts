import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

// Everything the Worker gets from Cloudflare (see wrangler.jsonc). GEMINI_API_KEY is a secret:
// `.dev.vars` locally, `npx wrangler secret put GEMINI_API_KEY` in production.
export interface Bindings {
  IMAGES: ImagesBinding;
  LIMITER: RateLimit;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL: string;
}

export type AppEnv = { Bindings: Bindings };

// Same cap the Express server had. A resized clothing photo is well under 1 MB.
const MAX_BODY_BYTES = 15 * 1024 * 1024;

const app = new Hono<AppEnv>();

app.use(
  '/api/*',
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'That upload is too large.', retryable: false }, 413),
  }),
);

app.get('/api/health', (c) => c.json({ status: 'ok', message: 'The Fitting Room backend is running!' }));

app.notFound((c) => c.json({ error: 'Not found.' }, 404));

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: 'Something went wrong.' }, 500);
});

export default app;
