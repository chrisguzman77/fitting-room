import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { pickOutfit, type ClosetItem } from './outfitPicker';
import { buildPrompt, cleanCloset, responseSchema, validateRecommendation } from './darling';
import { GeminiAnswerError, generateJson } from './gemini';
import { describeFailure, isImageDataUrl, removeBackground } from './backgroundRemoval';
import { ForecastUnavailableError, getForecast } from './weather';
import auth from './auth';
import { readJson } from './readJson';
import { requireUser, type SessionUser } from './sessions';

// Everything the Worker gets from Cloudflare (see wrangler.jsonc). GEMINI_API_KEY is a secret:
// `.dev.vars` locally, `npx wrangler secret put GEMINI_API_KEY` in production.
export interface Bindings {
  IMAGES: ImagesBinding;
  LIMITER: RateLimit;
  // Accounts, passkeys and sign-in sessions (tables in migrations/).
  DB: D1Database;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL: string;
}

// `user` is set by requireUser on every route that needs a signed-in user.
export type AppEnv = { Bindings: Bindings; Variables: { user?: SessionUser } };

// Same cap the Express server had. A resized clothing photo is well under 1 MB.
const MAX_BODY_BYTES = 15 * 1024 * 1024;

const app = new Hono<AppEnv>();

// Best effort only: Cloudflare counts per location, and enforcement on the Free plan is unconfirmed.
// Signed-in routes count per account. Sign-in routes have no account yet, so they count per IP.
const rateLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get('user');
  const key = user ? `${c.req.path}:user:${user.id}` : `${c.req.path}:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`;
  const { success } = await c.env.LIMITER.limit({ key });
  if (!success) {
    return c.json({ error: 'Too many requests. Please wait a minute and try again.', retryable: true }, 429);
  }
  await next();
};

app.use(
  '/api/*',
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'That upload is too large.', retryable: false }, 413),
  }),
);

// Every /api route except sign-in and the health check needs a signed-in user.
app.use('/api/*', requireUser);

// Sign-up and sign-in count per IP (there's no account yet), which slows account-making by script.
app.use('/api/auth/register/*', rateLimit);
app.use('/api/auth/login/*', rateLimit);
app.route('/api', auth);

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
      return c.json({ error: 'Darling sent back an answer we could not read. Please try again.' }, 502);
    }
    console.error('Gemini API Error:', error);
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
    console.error('Cloudflare Images error:', error);
    const failure = describeFailure(error);
    return c.json({ error: failure.error, retryable: failure.retryable }, failure.status);
  }
});

// The weather for a place and date, labelled "hot", "mild" or "cold".
app.get('/api/weather', async (c) => {
  const lat = c.req.query('lat');
  const lon = c.req.query('lon');

  if (!lat || !lon) {
    return c.json({ error: 'Please send lat and lon.' }, 400);
  }

  try {
    return c.json(await getForecast(lat, lon, c.req.query('date')));
  } catch (error) {
    if (error instanceof ForecastUnavailableError) {
      return c.json({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' }, 502);
    }
    console.error(error);
    return c.json({ error: 'Something went wrong getting the weather.' }, 500);
  }
});

app.notFound((c) => c.json({ error: 'Not found.' }, 404));

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: 'Something went wrong.' }, 500);
});

export default app;
