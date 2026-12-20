import { afterEach, describe, expect, it, vi } from 'vitest';
import app from './index';
import { fakeImages, postJson, rateLimiter, SIGNED_IN, testEnv } from './test-helpers';

describe('worker app', () => {
  it('reports health', async () => {
    const res = await app.request('/api/health', {}, testEnv());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', message: 'The Fitting Room backend is running!' });
  });

  it('answers unknown API paths with a JSON 404', async () => {
    const res = await app.request('/api/nope', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found.' });
  });

  it('refuses bodies over 15 MB', async () => {
    const res = await app.request(
      '/api/outfit',
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...SIGNED_IN }, body: 'x'.repeat(15 * 1024 * 1024 + 1) },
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

  it('is not rate limited', async () => {
    const limiter = rateLimiter(true);
    await app.request('/api/outfit', postJson({ closet: [] }), testEnv({ LIMITER: limiter }));
    expect(limiter.keys).toEqual([]);
  });

  it('rejects a malformed JSON body', async () => {
    const res = await app.request(
      '/api/outfit',
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...SIGNED_IN }, body: '{not json' },
      testEnv(),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send a closet with at least one item.' });
  });
});

describe('POST /api/recommend-outfit', () => {
  const closet = [
    { id: 't1', category: 'top', name: 'Pink Tee', image: 'data:image/png;base64,AAAA' },
    { id: 'b1', category: 'bottom', name: 'Jeans' },
    { id: 's1', category: 'shoes', name: 'Sneakers' },
  ];
  const ask = (body: object, env = testEnv()) => app.request('/api/recommend-outfit', postJson(body), env);
  const geminiSays = (answer: object | string) =>
    vi.fn(async () =>
      Response.json({
        candidates: [{ content: { parts: [{ text: typeof answer === 'string' ? answer : JSON.stringify(answer) }] } }],
      }),
    );

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('needs closet items', async () => {
    const res = await ask({ closet: [], request: 'brunch' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Closet items are required.' });
  });

  it('needs items with an id and a category', async () => {
    const res = await ask({ closet: [{ name: 'mystery' }], request: 'brunch' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Closet items need an id and a category.' });
  });

  it('needs something to style for', async () => {
    const res = await ask({ closet, request: '   ' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Tell Darling what you need help with.' });
  });

  it('explains when no Gemini key is set', async () => {
    const res = await ask({ closet, request: 'brunch' }, testEnv({ GEMINI_API_KEY: undefined }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "Ask Darling isn't set up yet: add GEMINI_API_KEY to .dev.vars (local) or as a Worker secret (production).",
    });
  });

  it('is rate limited', async () => {
    const res = await ask({ closet, request: 'brunch' }, testEnv({ LIMITER: rateLimiter(false) }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Too many requests. Please wait a minute and try again.', retryable: true });
  });

  it('keeps only pieces from the closet and never sends photos to Gemini', async () => {
    const fetchMock = geminiSays({
      mode: 'separates', top: 't1', bottom: 'b1', shoes: 'made-up', accessories: [],
      explanation: 'Cute!', stylingTips: [], limitations: [], missingPieces: [], meetsRequest: true, understood: {},
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await ask({ closet, request: 'brunch' });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { limitations: string[] };
    expect(body).toMatchObject({ top: 't1', bottom: 'b1', shoes: null, meetsRequest: false, selectedItemIds: ['t1', 'b1'] });
    expect(body.limitations).toContain("Darling mentioned a piece that isn't in your closet, so it was left out.");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body as string).not.toContain('data:image');
  });

  it('reports an answer that is not JSON', async () => {
    vi.stubGlobal('fetch', geminiSays('oops'));
    const res = await ask({ closet, request: 'brunch' });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Darling sent back an answer we could not read. Please try again.' });
  });

  it('reports a Gemini failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 500 })));
    const res = await ask({ closet, request: 'brunch' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Darling could not put an outfit together right now. Please try again.' });
  });
});

describe('POST /api/remove-background', () => {
  const photo = 'data:image/jpeg;base64,SlBFRw==';
  const remove = (body: object, env = testEnv()) => app.request('/api/remove-background', postJson(body), env);

  it('rejects anything that is not an image data URL', async () => {
    const res = await remove({ image: 'hello' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send an image as a data URL.', retryable: false });
  });

  it('ignores a body that was not sent as JSON', async () => {
    const images = fakeImages();
    const res = await app.request(
      '/api/remove-background',
      { method: 'POST', headers: { 'Content-Type': 'text/plain', ...SIGNED_IN }, body: JSON.stringify({ image: photo }) },
      testEnv({ IMAGES: images.binding }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send an image as a data URL.', retryable: false });
    expect(images.calls).toHaveLength(0);
  });

  it('returns the cut-out', async () => {
    const res = await remove({ image: photo }, testEnv({ IMAGES: fakeImages('V0VCUA==').binding }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ image: 'data:image/webp;base64,V0VCUA==' });
  });

  it('offers a retry when Cloudflare Images fails', async () => {
    const res = await remove({ image: photo }, testEnv({ IMAGES: fakeImages('', new Error('boom')).binding }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Background removal failed.', retryable: true });
  });

  it('explains when the free monthly limit is used up', async () => {
    const limitError = Object.assign(new Error('limit'), { code: 9422 });
    const res = await remove({ image: photo }, testEnv({ IMAGES: fakeImages('', limitError).binding }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'Background removal has reached its free monthly limit. Keep the original photo for now.',
      retryable: false,
    });
  });

  it('is rate limited', async () => {
    const res = await remove({ image: photo }, testEnv({ LIMITER: rateLimiter(false) }));
    expect(res.status).toBe(429);
  });

  it('limits per path and account', async () => {
    const limiter = rateLimiter(true);
    await remove({ image: photo }, testEnv({ IMAGES: fakeImages().binding, LIMITER: limiter }));
    expect(limiter.keys).toEqual(['/api/remove-background:user:user-test']);
  });
});

describe('GET /api/weather', () => {
  const openMeteo = (high: number) =>
    Response.json({
      daily: {
        time: ['2026-12-24'],
        temperature_2m_max: [high],
        temperature_2m_min: [50],
        precipitation_probability_max: [30],
      },
    });
  const requestedUrl = (fetchMock: ReturnType<typeof vi.fn>) =>
    new URL(String((fetchMock.mock.calls[0] as unknown as [URL])[0]));

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('needs a location', async () => {
    const res = await app.request('/api/weather?lat=40.7', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send lat and lon.' });
  });

  it('returns the forecast for the requested day', async () => {
    const fetchMock = vi.fn(async () => openMeteo(72));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.request('/api/weather?lat=40.71&lon=-74.01&date=2026-12-24', { headers: SIGNED_IN }, testEnv());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ date: '2026-12-24', high: 72, low: 50, rainChance: 30, weather: 'mild' });
    const url = requestedUrl(fetchMock);
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: '40.71',
      longitude: '-74.01',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      temperature_unit: 'fahrenheit',
      timezone: 'auto',
      start_date: '2026-12-24',
      end_date: '2026-12-24',
    });
  });

  it('asks for today when no date is given', async () => {
    const fetchMock = vi.fn(async () => openMeteo(85));
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.request('/api/weather?lat=1&lon=2', { headers: SIGNED_IN }, testEnv());

    expect(((await res.json()) as { weather: string }).weather).toBe('hot');
    const url = requestedUrl(fetchMock);
    expect(url.searchParams.get('forecast_days')).toBe('1');
    expect(url.searchParams.has('start_date')).toBe(false);
  });

  it('explains when Open-Meteo has no forecast', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('out of range', { status: 400 })));
    const res = await app.request('/api/weather?lat=1&lon=2&date=2027-06-01', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' });
  });
});
