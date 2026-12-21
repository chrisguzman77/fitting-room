import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from './index';
import { fakeImages, postJson, rateLimiter, SAME_ORIGIN, SIGNED_IN, testEnv } from './test-helpers';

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

  it('refuses bodies over 1 MB', async () => {
    const res = await app.request(
      '/api/outfit',
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...SIGNED_IN }, body: 'x'.repeat(1024 * 1024 + 1) },
      testEnv(),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'That upload is too large.', retryable: false });
  });

  it('gives a piece edit the same room for a photo as an add', async () => {
    const send = (size: number) =>
      app.request(
        '/api/items/item-1',
        { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...SIGNED_IN, Origin: 'http://localhost' }, body: 'x'.repeat(size) },
        testEnv(),
      );
    // Past the 1 MB JSON limit it still reaches the route (which finds no such piece); past 4 MB it is refused.
    expect((await send(2 * 1024 * 1024)).status).toBe(404);
    expect((await send(4 * 1024 * 1024 + 1024 * 1024)).status).toBe(413);
  });

  it('lets a photo past 1 MB reach remove-background but refuses one over 15 MB', async () => {
    const send = (size: number) =>
      app.request(
        '/api/remove-background',
        { method: 'POST', headers: { 'Content-Type': 'application/json', ...SIGNED_IN }, body: 'x'.repeat(size) },
        testEnv(),
      );
    expect((await send(2 * 1024 * 1024)).status).toBe(400);
    expect((await send(15 * 1024 * 1024 + 1)).status).toBe(413);
  });

  it('turns away a signed-out caller before reading a large body', async () => {
    const res = await app.request(
      '/api/outfit',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(2 * 1024 * 1024) },
      testEnv(),
    );
    expect(res.status).toBe(401);
  });
});

describe('API response headers', () => {
  const expectHeaders = (res: Response) => {
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'");
  };

  it('are on a success', async () => {
    const res = await app.request('/api/health', {}, testEnv());
    expect(res.status).toBe(200);
    expectHeaders(res);
  });

  it('are on a 400', async () => {
    const res = await app.request('/api/outfit', postJson({ closet: [] }), testEnv());
    expect(res.status).toBe(400);
    expectHeaders(res);
  });

  it('are on a 401', async () => {
    const res = await app.request('/api/outfit', { method: 'POST', body: '{}' }, testEnv());
    expect(res.status).toBe(401);
    expectHeaders(res);
  });

  it('are on a 404', async () => {
    const res = await app.request('/api/nope', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(404);
    expectHeaders(res);
  });

  it('are on a 413', async () => {
    const res = await app.request(
      '/api/outfit',
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...SIGNED_IN }, body: 'x'.repeat(1024 * 1024 + 1) },
      testEnv(),
    );
    expect(res.status).toBe(413);
    expectHeaders(res);
  });

  it('are on a 429', async () => {
    const limited = await app.request('/api/recommend-outfit', postJson({}), testEnv({ LIMITER: rateLimiter(false) }));
    expect(limited.status).toBe(429);
    expectHeaders(limited);
  });

  it('rate-limits sign-in before reading a large body', async () => {
    const res = await app.request(
      '/api/auth/login/options',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(1024 * 1024 + 1) },
      testEnv({ LIMITER: rateLimiter(false) }),
    );
    expect(res.status).toBe(429);
  });

  it('are on a 500 from onError', async () => {
    const env = testEnv();
    env.DB.prepare = () => {
      throw new Error('db down');
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await app.request('/api/outfit', postJson({ closet: [] }), env);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Something went wrong.' });
    expectHeaders(res);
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
      { method: 'POST', headers: { 'Content-Type': 'text/plain', ...SIGNED_IN, ...SAME_ORIGIN }, body: JSON.stringify({ image: photo }) },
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
        weather_code: [3],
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
    expect(await res.json()).toEqual({ date: '2026-12-24', high: 72, low: 50, rainChance: 30, weather: 'mild', condition: 'cloudy' });
    const url = requestedUrl(fetchMock);
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: '40.71',
      longitude: '-74.01',
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code',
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

  it.each([
    ['a comma list', 'lat=1,2&lon=3,4'],
    ['a latitude out of range', 'lat=91&lon=0'],
    ['a longitude out of range', 'lat=0&lon=181'],
    ['exponent notation', 'lat=1e1&lon=2'],
    ['text', 'lat=abc&lon=2'],
    ['a made-up date', 'lat=1&lon=2&date=2026-02-31'],
    ['a date with extra text', 'lat=1&lon=2&date=2026-12-24,2026-12-25'],
  ])('refuses %s without calling Open-Meteo', async (_name, query) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request(`/api/weather?${query}`, { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Please send a valid lat, lon and date (YYYY-MM-DD).' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends Open-Meteo the cleaned-up numbers', async () => {
    const fetchMock = vi.fn(async () => openMeteo(72));
    vi.stubGlobal('fetch', fetchMock);
    await app.request('/api/weather?lat=040.7128999&lon=-74.0060001', { headers: SIGNED_IN }, testEnv());
    const url = requestedUrl(fetchMock);
    expect(url.searchParams.get('latitude')).toBe('40.7129');
    expect(url.searchParams.get('longitude')).toBe('-74.006');
  });

  it('rate limits per account', async () => {
    const LIMITER = rateLimiter(false);
    const res = await app.request('/api/weather?lat=1&lon=2', { headers: SIGNED_IN }, testEnv({ LIMITER }));
    expect(res.status).toBe(429);
    expect(LIMITER.keys).toEqual(['/api/weather:user:user-test']);
  });

  it('explains when Open-Meteo has no forecast', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('out of range', { status: 400 })));
    const res = await app.request('/api/weather?lat=1&lon=2&date=2027-06-01', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' });
  });
});

describe('GET /api/weather/week', () => {
  const week = () =>
    Response.json({
      daily: {
        time: ['2026-12-20', '2026-12-21'],
        temperature_2m_max: [58, null],
        temperature_2m_min: [42, null],
        precipitation_probability_max: [20, null],
        weather_code: [61, null],
      },
    });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the week from one Open-Meteo call, without days that have no forecast', async () => {
    const fetchMock = vi.fn(async () => week());
    vi.stubGlobal('fetch', fetchMock);

    const res = await app.request('/api/weather/week?lat=40.71&lon=-74.01&start=2026-12-20', { headers: SIGNED_IN }, testEnv());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      days: [{ date: '2026-12-20', high: 58, low: 42, rainChance: 20, weather: 'cold', condition: 'rain' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchMock.mock.calls[0] as unknown as [URL])[0]));
    expect(url.searchParams.get('start_date')).toBe('2026-12-20');
    expect(url.searchParams.get('end_date')).toBe('2026-12-26');
  });

  it.each([
    ['no start', 'lat=1&lon=2'],
    ['no location', 'start=2026-12-20'],
    ['a made-up date', 'lat=1&lon=2&start=2026-02-31'],
    ['a comma list', 'lat=1,2&lon=3&start=2026-12-20'],
  ])('refuses %s without calling Open-Meteo', async (_name, query) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await app.request(`/api/weather/week?${query}`, { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rate limits per account', async () => {
    const LIMITER = rateLimiter(false);
    const res = await app.request('/api/weather/week?lat=1&lon=2&start=2026-12-20', { headers: SIGNED_IN }, testEnv({ LIMITER }));
    expect(res.status).toBe(429);
    expect(LIMITER.keys).toEqual(['/api/weather/week:user:user-test']);
  });

  it('explains when Open-Meteo has no forecast', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('out of range', { status: 400 })));
    const res = await app.request('/api/weather/week?lat=1&lon=2&start=2027-06-01', { headers: SIGNED_IN }, testEnv());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Could not get the weather. Forecasts only go about 2 weeks ahead.' });
  });
});
