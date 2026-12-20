import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { pickOutfit, type ClosetItem } from './outfitPicker';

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

// Parse a JSON body. Anything that isn't a JSON object becomes {}, so each route's checks reject it.
async function readJson(req: { json(): Promise<unknown> }): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

app.use(
  '/api/*',
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'That upload is too large.', retryable: false }, 413),
  }),
);

app.get('/api/health', (c) => c.json({ status: 'ok', message: 'The Fitting Room backend is running!' }));

// "Style Me!": the frontend sends the closet (without photos) and the user's choices.
app.post('/api/outfit', async (c) => {
  // mode is optional: 'separates' (top + bottom) or 'dress'.
  const { closet, aesthetic, weather, mode } = await readJson(c.req);

  if (!Array.isArray(closet) || closet.length === 0) {
    return c.json({ error: 'Please send a closet with at least one item.' }, 400);
  }

  const items = closet.filter((item): item is ClosetItem => typeof item === 'object' && item !== null);
  return c.json(pickOutfit(items, aesthetic, weather, mode));
});

app.notFound((c) => c.json({ error: 'Not found.' }, 404));

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: 'Something went wrong.' }, 500);
});

export default app;
