// Calls Gemini's REST API directly (no SDK: one call is all the app needs) and returns the JSON answer.

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// Gemini answered, but not with JSON.
export class GeminiAnswerError extends Error {}

export interface GeminiRequest {
  apiKey: string;
  model: string;
  prompt: string;
  responseSchema: object;
  temperature: number;
}

// Output tokens include thinking tokens. A real answer is about 1,000 tokens (under 5 KB of JSON),
// and "low" thinking adds a few hundred, so this never cuts off a normal answer but stops runaway calls.
const MAX_OUTPUT_TOKENS = 4096;
// gemini-3.8-flash supports low, medium and high (not minimal).
const THINKING_LEVEL = 'low';
// Enough of an upstream error to diagnose it without flooding the logs.
const MAX_ERROR_BODY = 500;

interface GenerateContentResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
}

export async function generateJson({ apiKey, model, prompt, responseSchema, temperature }: GeminiRequest): Promise<unknown> {
  const response = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema,
        temperature,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: THINKING_LEVEL },
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini returned ${response.status}: ${(await response.text()).slice(0, MAX_ERROR_BODY)}`);
  }

  const data = (await response.json()) as GenerateContentResponse;
  // Cut off at the token cap: the JSON is incomplete, so treat it like any unreadable answer.
  if (data.candidates?.[0]?.finishReason === 'MAX_TOKENS') {
    throw new GeminiAnswerError('Gemini ran out of output tokens before finishing.');
  }
  const text = (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('');
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new GeminiAnswerError('Gemini sent back text that is not JSON.');
  }
}
