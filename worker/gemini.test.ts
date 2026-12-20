import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiAnswerError, generateJson } from './gemini';

const request = { apiKey: 'k', model: 'gemini-test', prompt: 'hi', responseSchema: { type: 'OBJECT' }, temperature: 0.7 };

function geminiReply(...texts: string[]) {
  return Response.json({ candidates: [{ content: { parts: texts.map((text) => ({ text })) } }] });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('generateJson', () => {
  it('sends the prompt, schema and temperature to the chosen model', async () => {
    const fetchMock = vi.fn(async () => geminiReply('{"ok":true}'));
    vi.stubGlobal('fetch', fetchMock);

    expect(await generateJson(request)).toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', 'x-goog-api-key': 'k' });
    expect(JSON.parse(init.body as string)).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'OBJECT' }, temperature: 0.7 },
    });
  });

  it('joins an answer split across several parts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => geminiReply('{"a":', '1}')));
    expect(await generateJson(request)).toEqual({ a: 1 });
  });

  it('treats an empty answer as an empty object', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ candidates: [] })));
    expect(await generateJson(request)).toEqual({});
  });

  it('throws GeminiAnswerError when the answer is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => geminiReply('not json')));
    await expect(generateJson(request)).rejects.toBeInstanceOf(GeminiAnswerError);
  });

  it('throws a plain error when Gemini returns an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('quota', { status: 429 })));
    const error = await generateJson(request).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(GeminiAnswerError);
    expect((error as Error).message).toBe('Gemini returned 429: quota');
  });
});
