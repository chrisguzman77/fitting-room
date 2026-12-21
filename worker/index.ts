import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { csrf } from 'hono/csrf';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { pickOutfit, type ClosetItem } from './outfitPicker';
import { buildPrompt, cleanCloset, responseSchema, validateRecommendation } from './darling';
import { GeminiAnswerError, generateJson } from './gemini';
import { describeFailure, isImageDataUrl, removeBackground } from './backgroundRemoval';
import { ForecastUnavailableError, getForecast, getWeekForecast, parseForecastRequest } from './weather';
import auth from './auth';
import closet, { emptyPhotoTrash } from './closet';
import { logError } from './log';
import { readJson } from './readJson';
import { requireUser, type SessionUser } from './sessions';

// Everything the Worker gets from Cloudflare (see wrangler.jsonc). GEMINI_API_KEY is a secret:
// `.dev.vars` locally, `npx wrangler secret put GEMINI_API_KEY` in production.
export interface Bindings {
  IMAGES: ImagesBinding;
  LIMITER: RateLimit;
  // Closet writes have their own limiter, so moving a whole closet in doesn't use up the others.
  WRITE_LIMITER: RateLimit;
  // Accounts, passkeys, sign-in sessions, and each account's clothes, looks, plans and subcategories (tables in migrations/).
  DB: D1Database;
  // Clothing photos, keyed photo/{userId}/{itemId}.
  PHOTOS: KVNamespace;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL: string;
}

// `user` is set by requireUser on every route that needs a signed-in user.
export type AppEnv = { Bindings: Bindings; Variables: { user?: SessionUser } };

// Every request is JSON text (a closet without photos, a passkey response) and well under 1 MB.
const MAX_BODY_BYTES = 1024 * 1024;
// Only a clothing photo is big: the client sends a 1000 px JPEG, but keep the cap the Express server had.
const MAX_PHOTO_BODY_BYTES = 15 * 1024 * 1024;
// A new closet piece: its JSON plus a photo of up to 3 MB.
const MAX_ITEM_BODY_BYTES = 4 * 1024 * 1024;

const app = new Hono<AppEnv>();

const tooManyRequests = (c: Context) =>
  c.json({ error: 'Too many requests. Please wait a minute and try again.', retryable: true }, 429);

// Best effort only: Cloudflare counts per location, and enforcement on the Free plan is unconfirmed.
// Signed-in routes count per account. Sign-in routes have no account yet, so they count per IP.
const rateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  const key = user ? `${c.req.path}:user:${user.id}` : `${c.req.path}:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`;
  const { success } = await c.env.LIMITER.limit({ key });
  if (!success) return tooManyRequests(c);
  await next();
};

// Closet writes count per account across all of them. Only signed-in routes use it.
const writeLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { success } = await c.env.WRITE_LIMITER.limit({ key: `user:${c.get('user')!.id}` });
  if (!success) return tooManyRequests(c);
  await next();
};

// API answers are JSON, never pages or anything worth caching. This comes first so it also
// covers the answers that return early (401, 413, 429) and the 404 and 500 ones.
app.use(
  '/api/*',
  secureHeaders({
    strictTransportSecurity: 'max-age=31536000; includeSubDomains',
    xFrameOptions: 'DENY',
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
  }),
);
app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

// Every /api route except sign-in and the health check needs a signed-in user. This runs before
// the body limit so a signed-out caller can't make the Worker read a large body.
app.use('/api/*', requireUser);

// Form posts and body-less writes (which a page on another site could send) must come from this site,
// checked by Origin or Sec-Fetch-Site. A refusal is a plain 403, passed on by onError.
app.use('/api/*', csrf());

// Sign-up and sign-in count per IP (there's no account yet), which slows account-making by script.
// They run before the body limit, which reads a whole chunked body into memory, so a limited caller can't make us hold 1 MB.
app.use('/api/auth/register/*', rateLimit);
app.use('/api/auth/login/*', rateLimit);
app.on(['POST', 'PATCH', 'DELETE'], ['/api/items/*', '/api/looks/*', '/api/plans/*', '/api/subcategories/*'], writeLimit);

const tooLarge = (c: Context) => c.json({ error: 'That upload is too large.', retryable: false }, 413);
const smallBody = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: tooLarge,
});
const photoBody = bodyLimit({
  maxSize: MAX_PHOTO_BODY_BYTES,
  onError: tooLarge,
});
const itemBody = bodyLimit({
  maxSize: MAX_ITEM_BODY_BYTES,
  onError: tooLarge,
});
app.use('/api/*', (c, next) => {
  if (c.req.method === 'POST' && c.req.path === '/api/remove-background') return photoBody(c, next);
  if (c.req.method === 'POST' && c.req.path === '/api/items') return itemBody(c, next);
  // An edit may carry a new photo, like an add.
  if (c.req.method === 'PATCH' && c.req.path.startsWith('/api/items/')) return itemBody(c, next);
  return smallBody(c, next);
});

app.route('/api', auth);
app.route('/api', closet);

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

// Ask Darling: turn the user's own words into an outfit from their saved closet.
app.post('/api/recommend-outfit', rateLimit, async (c) => {
  const { closet, request, occasion, aesthetic, weather, forecast, today, avoid } = await readJson(c.req);

  if (!Array.isArray(closet) || closet.length === 0) {
    return c.json({ error: 'Closet items are required.' }, 400);
  }

  const items = cleanCloset(closet);
  if (items.length === 0) {
    return c.json({ error: 'Closet items need an id and a category.' }, 400);
  }

  const hasRequest = [request, occasion, aesthetic].some((value) => typeof value === 'string' && value.trim());
  if (!hasRequest) {
    return c.json({ error: 'Tell Darling what you need help with.' }, 400);
  }

  if (!c.env.GEMINI_API_KEY) {
    return c.json(
      { error: "Ask Darling isn't set up yet: add GEMINI_API_KEY to .dev.vars (local) or as a Worker secret (production)." },
      503,
    );
  }

  try {
    const answer = await generateJson({
      apiKey: c.env.GEMINI_API_KEY,
      model: c.env.GEMINI_MODEL,
      prompt: buildPrompt({ closet: items, request, occasion, aesthetic, weather, forecast, today, avoid }),
      responseSchema,
      // A little more variety when the user asks to "Try Another".
      temperature: Array.isArray(avoid) && avoid.length > 0 ? 1 : 0.7,
    });
    return c.json(validateRecommendation(answer, items));
  } catch (error) {
    if (error instanceof GeminiAnswerError) {
      logError('Gemini answer unreadable:', error);
      return c.json({ error: 'Darling sent back an answer we could not read. Please try again.' }, 502);
    }
    logError('Gemini API Error:', error);
    return c.json({ error: 'Darling could not put an outfit together right now. Please try again.' }, 500);
  }
});

// Remove the background from a clothing photo. The frontend sends it as a data URL.
app.post('/api/remove-background', rateLimit, async (c) => {
  const { image } = await readJson(c.req);

  if (!isImageDataUrl(image)) {
    return c.json({ error: 'Please send an image as a data URL.', retryable: false }, 400);
  }

  try {
    return c.json({ image: await removeBackground(c.env.IMAGES, image) });
  } catch (error) {
    logError('Cloudflare Images error:', error);
    const failure = describeFailure(error);
    return c.json({ error: failure.error, retryable: failure.retryable }, failure.status);
  }
});

// The weather for a place and date, labelled "hot", "mild" or "cold".
app.get('/api/weather', rateLimit, async (c) => {
  const lat = c.req.query('lat');
  const lon = c.req.query('lon');

  if (!lat || !lon) {
    return c.json({ error: 'Please send lat and lon.' }, 400);
  }

  const request = parseForecastRequest(lat, lon, c.req.query('date'));
  if (!request) {
    return c.json({ error: 'Please send a valid lat, lon and date (YYYY-MM-DD).' }, 400);
  }

  try {
    return c.json(await getForecast(request.lat, request.lon, request.date));
  } catch (error) {
    if (error instanceof ForecastUnavailableError) {
      return c.json({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' }, 502);
    }
    logError('Weather error:', error);
    return c.json({ error: 'Something went wrong getting the weather.' }, 500);
  }
});

// Seven days of weather from one Open-Meteo call, for My Week.
app.get('/api/weather/week', rateLimit, async (c) => {
  const lat = c.req.query('lat');
  const lon = c.req.query('lon');
  const start = c.req.query('start');

  if (!lat || !lon || !start) {
    return c.json({ error: 'Please send lat, lon and start.' }, 400);
  }

  const request = parseForecastRequest(lat, lon, start);
  if (!request) {
    return c.json({ error: 'Please send a valid lat, lon and start date (YYYY-MM-DD).' }, 400);
  }

  try {
    return c.json({ days: await getWeekForecast(request.lat, request.lon, start) });
  } catch (error) {
    if (error instanceof ForecastUnavailableError) {
      return c.json({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' }, 502);
    }
    logError('Weather error:', error);
    return c.json({ error: 'Something went wrong getting the weather.' }, 500);
  }
});

app.notFound((c) => c.json({ error: 'Not found.' }, 404));

app.onError((error, c) => {
  // csrf() is the only middleware here that refuses with a 403. It answers plain text, and the app reads `error`.
  if (error instanceof HTTPException && error.status === 403) {
    return c.json({ error: 'This request came from another site, so it was blocked.' }, 403);
  }
  // Any other answer a middleware chose on purpose passes through as it is.
  if (error instanceof HTTPException) return error.getResponse();
  logError('Unhandled error:', error);
  return c.json({ error: 'Something went wrong.' }, 500);
});

// The cron in wrangler.jsonc: delete photos left in the trash (see emptyPhotoTrash).
async function scheduled(_controller: ScheduledController, env: Bindings): Promise<void> {
  await emptyPhotoTrash(env);
}

// Tests call the Hono app directly.
export { app };
export default { fetch: app.fetch, scheduled } satisfies ExportedHandler<Bindings>;
