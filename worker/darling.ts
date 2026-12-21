// "Ask Darling": the prompt, response shape and safety checks for Gemini outfit recommendations
// (ported from server/darling.js). Kept apart from the route so it can be tested without calling Gemini.

type Mode = 'separates' | 'dress';
type Slot = 'top' | 'bottom' | 'dress' | 'shoes';
type Data = Record<string, unknown>;

// Which slots each outfit type uses. Accessories are always optional.
const SLOTS: Record<Mode, Slot[]> = {
  separates: ['top', 'bottom', 'shoes'],
  dress: ['dress', 'shoes'],
};
const MAX_ITEMS = 300;
// Cap on the wardrobe JSON in the prompt, in characters. A realistic 300-item closet is about 60,000.
const MAX_CLOSET_CHARS = 100_000;
// Real ids are short. Clipping one would break id matching, so longer ids are dropped instead.
const MAX_ID_LENGTH = 100;

export interface StylistItem {
  id: string;
  name: string;
  category: string;
  color: string;
  warmth: string;
  tags: string[];
  // Names (not ids) of the owner's own subcategories for this piece.
  subcategories: string[];
}

export interface PromptInput {
  closet: StylistItem[];
  request?: unknown;
  occasion?: unknown;
  aesthetic?: unknown;
  weather?: unknown;
  forecast?: unknown;
  today?: unknown;
  avoid?: unknown;
}

export interface Recommendation {
  mode: Mode;
  top: string | null;
  bottom: string | null;
  dress: string | null;
  shoes: string | null;
  accessories: string[];
  selectedItemIds: string[];
  understood: Record<string, string>;
  explanation: string;
  stylingTips: string[];
  limitations: string[];
  missingPieces: string[];
  meetsRequest: boolean;
  stylistComment: string;
}

function isData(value: unknown): value is Data {
  return typeof value === 'object' && value !== null;
}

// Control characters, and invisible formatting ones (zero-width, bidi marks, line/paragraph separators).
// The zero-width joiner and non-joiner stay: emoji sequences and Persian/Indic text need them.
const INVISIBLE = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const HAS_INVISIBLE = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// Padding with these would balloon after JSON.stringify (one control char becomes 6), so they never reach the prompt.
// Line breaks and tabs (which count as whitespace) become spaces so words don't glue together; runs of spaces collapse.
export function clip(value: unknown, max = 200): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(INVISIBLE, (char) => (/\s/.test(char) ? ' ' : ''))
    .replace(/\s+/g, ' ');
  return cleaned.trim().slice(0, max);
}

function stringList(value: unknown, maxItems = 5, maxLength = 240): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((text) => clip(text, maxLength)).filter(Boolean).slice(0, maxItems);
}

// Keep only the item info the stylist needs (never photos), and only well-formed items.
export function cleanCloset(closet: unknown[]): StylistItem[] {
  const items = closet
    .filter(
      (item): item is Data & { id: string; category: string } =>
        isData(item) && typeof item.id === 'string' && item.id.length <= MAX_ID_LENGTH && !HAS_INVISIBLE.test(item.id) && typeof item.category === 'string',
    )
    .slice(0, MAX_ITEMS)
    .map((item) => ({
      id: item.id,
      name: clip(item.name, 80),
      category: clip(item.category, 40),
      color: clip(item.color, 40),
      warmth: clip(item.warmth, 20),
      tags: stringList(item.tags, 10, 40),
      subcategories: stringList(item.subcategories, 10, 30),
    }));

  // Keep items in order until the wardrobe JSON would pass the cap, then drop the rest.
  let size = 2;
  const kept: StylistItem[] = [];
  for (const item of items) {
    size += JSON.stringify(item).length + 1;
    if (size > MAX_CLOSET_CHARS) break;
    kept.push(item);
  }
  return kept;
}

// Gemini's structured-output schema. The type names are the REST API's strings
// (the same values as the SDK's Type enum).
export const responseSchema = {
  type: 'OBJECT',
  properties: {
    understood: {
      type: 'OBJECT',
      description: 'Short phrases for what the user asked for. Empty string when unknown.',
      properties: {
        occasion: { type: 'STRING' },
        dressCode: { type: 'STRING' },
        weather: { type: 'STRING' },
        aesthetic: { type: 'STRING' },
        colors: { type: 'STRING' },
        formality: { type: 'STRING' },
        notes: { type: 'STRING' },
      },
    },
    mode: { type: 'STRING', enum: ['separates', 'dress'] },
    top: { type: 'STRING', description: 'Closet id of a "top" item, or "".' },
    bottom: { type: 'STRING', description: 'Closet id of a "bottom" item, or "".' },
    dress: { type: 'STRING', description: 'Closet id of a "dress" item, or "".' },
    shoes: { type: 'STRING', description: 'Closet id of a "shoes" item, or "".' },
    accessories: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Closet ids of "accessory" items.' },
    explanation: { type: 'STRING' },
    stylingTips: { type: 'ARRAY', items: { type: 'STRING' } },
    limitations: { type: 'ARRAY', items: { type: 'STRING' } },
    missingPieces: { type: 'ARRAY', items: { type: 'STRING' } },
    meetsRequest: { type: 'BOOLEAN' },
  },
  required: [
    'understood', 'mode', 'top', 'bottom', 'dress', 'shoes', 'accessories',
    'explanation', 'stylingTips', 'limitations', 'missingPieces', 'meetsRequest',
  ],
};

function describeForecast(forecast: unknown): string {
  if (!isData(forecast)) return '';
  const high = Number(forecast.high);
  const low = Number(forecast.low);
  if (!Number.isFinite(high) || !Number.isFinite(low)) return '';
  const rain = Number(forecast.rainChance);
  const rainText = Number.isFinite(rain) ? `, ${Math.round(rain)}% chance of rain` : '';
  return `Forecast for ${clip(forecast.date, 10) || 'the day'}: high ${Math.round(high)}°F, low ${Math.round(low)}°F${rainText}.`;
}

export function buildPrompt({ closet, request, occasion, aesthetic, weather, forecast, today, avoid }: PromptInput): string {
  const lines = [
    'You are Darling, the warm, witty personal stylist in "Outfit Darling", a 90s/Y2K-inspired dress-up closet app.',
    `Today's date: ${clip(today, 10) || new Date().toISOString().slice(0, 10)}.`,
    '',
    "THE USER'S REQUEST (their own words, the most important input):",
    `"""${clip(request, 600) || 'Something cute for today.'}"""`,
  ];

  if (clip(occasion, 80)) lines.push(`Occasion picked in the app: ${clip(occasion, 80)}.`);
  if (clip(aesthetic, 80)) lines.push(`Aesthetic picked in the app: ${clip(aesthetic, 80)}.`);
  if (typeof weather === 'string' && ['hot', 'mild', 'cold'].includes(weather)) {
    lines.push(`Weather picked in the app: ${weather}. If the user's own words describe the weather differently, follow the user's words.`);
  }
  const forecastText = describeForecast(forecast);
  lines.push(
    forecastText
      ? `${forecastText} If the user's own words describe the weather differently, follow the user's words.`
      : 'No forecast was provided. Only use weather the user described or picked; never invent a forecast.',
  );

  const previous = Array.isArray(avoid) ? avoid.filter(Array.isArray).slice(-5).map((entry) => stringList(entry, 6, 44)) : [];
  if (previous.length > 0) {
    lines.push(
      `Combinations already suggested (pick a noticeably different one if the wardrobe allows, keeping the same requirements): ${JSON.stringify(previous)}`,
    );
  }

  lines.push(
    '',
    "THE USER'S WARDROBE (the ONLY clothes you may use):",
    JSON.stringify(closet),
    '',
    'How to style:',
    '1. Work out the occasion, dress code, weather or temperature, aesthetic, colors, theme, formality, comfort needs and any explicit likes or dislikes. Put short phrases in "understood" ("" when unknown).',
    '2. Consider both outfit modes and pick the one that suits the request best:',
    '   - "separates": one "top", one "bottom" and one "shoes".',
    '   - "dress": one "dress" and one "shoes".',
    '3. Use ONLY ids that appear in the wardrobe, copied exactly. Each id must belong to an item whose category matches its slot. Never invent items or ids.',
    '   Each item\'s "subcategories" are the owner\'s own labels for it (like "Work" or "Going out"). Use them when the request mentions them. Slot matching still uses "category" only.',
    '4. Use "" for a slot when nothing in the wardrobe suits it, and for every slot of the mode you did not choose.',
    '5. "accessories": 0 to 3 ids of items with category "accessory", only if they help. Accessories are optional.',
    '6. Be honest. If the wardrobe cannot meet the request (for example a black-tie event when the user only owns jeans and casual tops), set "meetsRequest" to false, say plainly in "limitations" that the outfit does not meet the dress code, list what is missing in "missingPieces" as general descriptions (like "floor-length evening gown"), and you may still pick the closest available pieces. Never claim an outfit meets a dress code it does not.',
    '7. "explanation": 2 or 3 friendly sentences on why this outfit works for the request. Refer to pieces by their names.',
    '8. "stylingTips": 0 to 3 short, practical tips (tucking, layering, how to wear it).',
  );

  return lines.join('\n');
}

// Never trust the model's ids: keep only ids that exist in this closet and match their slot.
export function validateRecommendation(raw: unknown, closet: StylistItem[]): Recommendation {
  const answer: Data = isData(raw) ? raw : {};
  const byId = new Map(closet.map((item) => [item.id, item]));
  const mode: Mode = answer.mode === 'dress' ? 'dress' : 'separates';
  const outfit: Pick<Recommendation, Slot | 'accessories'> = {
    top: null,
    bottom: null,
    dress: null,
    shoes: null,
    accessories: [],
  };
  let invalid = 0;

  for (const slot of SLOTS[mode]) {
    const id = clip(answer[slot]);
    if (!id) continue;
    if (byId.get(id)?.category === slot) outfit[slot] = id;
    else invalid += 1;
  }

  for (const value of Array.isArray(answer.accessories) ? answer.accessories : []) {
    const id = clip(value);
    if (!id) continue;
    if (byId.get(id)?.category === 'accessory' && !outfit.accessories.includes(id)) {
      if (outfit.accessories.length < 3) outfit.accessories.push(id);
    } else {
      invalid += 1;
    }
  }

  const selectedItemIds = [...SLOTS[mode].map((slot) => outfit[slot]), ...outfit.accessories].filter(
    (id): id is string => Boolean(id),
  );
  const limitations = stringList(answer.limitations, 5, 300);
  if (invalid > 0) limitations.push("Darling mentioned a piece that isn't in your closet, so it was left out.");
  if (selectedItemIds.length === 0 && limitations.length === 0) {
    limitations.push("Darling couldn't find pieces in your closet that work for this request.");
  }

  const understoodRaw: Data = isData(answer.understood) ? answer.understood : {};
  const understood: Record<string, string> = {};
  for (const key of ['occasion', 'dressCode', 'weather', 'aesthetic', 'colors', 'formality', 'notes']) {
    understood[key] = clip(understoodRaw[key], 60);
  }
  const explanation = clip(answer.explanation, 700);

  return {
    mode,
    ...outfit,
    selectedItemIds,
    understood,
    explanation,
    stylingTips: stringList(answer.stylingTips, 3, 240),
    limitations,
    missingPieces: stringList(answer.missingPieces, 5, 80),
    meetsRequest: answer.meetsRequest === true && invalid === 0 && selectedItemIds.length > 0,
    // Kept so the original { selectedItemIds, stylistComment } response shape still works.
    stylistComment: explanation,
  };
}
