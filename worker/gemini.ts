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

interface GenerateContentResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

export async function generateJson({ apiKey, model, prompt, responseSchema, temperature }: GeminiRequest): Promise<unknown> {
  const response = await fetch(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema, temperature },
    }),
  });

  if (!response.ok) {
    throw new Error(`Gemini returned ${response.status}: ${await response.text()}`);
  }

  const data = (await response.json()) as GenerateContentResponse;
  const text = (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('');
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new GeminiAnswerError('Gemini sent back text that is not JSON.');
  }
}
