// "Style Me!": the rule-based outfit picker (ported from server/outfitPicker.js).

export interface ClosetItem {
  id?: unknown;
  category?: unknown;
  warmth?: unknown;
  tags?: unknown;
  [key: string]: unknown;
}

export type OutfitType = 'separates' | 'dress';

export interface PickedOutfit {
  type: OutfitType;
  top: ClosetItem | null;
  bottom: ClosetItem | null;
  dress: ClosetItem | null;
  shoes: ClosetItem | null;
}

// Which warmth levels make sense for each kind of weather.
const warmthForWeather: Record<string, string[]> = {
  hot: ['light'],
  mild: ['light', 'medium'],
  cold: ['medium', 'warm'],
};

// Grab a random item from a list.
function randomFrom<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

// Pick the best item for ONE category (like "top" or "shoes").
function pickItem(closet: ClosetItem[], category: string, aesthetic: unknown, weather: unknown): ClosetItem | null {
  // 1. Only keep items in this category.
  const items = closet.filter((item) => item.category === category);
  if (items.length === 0) return null;

  // 2. Prefer items that fit the weather.
  // Items with no warmth (shoes have no fabric weight) fit any weather.
  const okWarmth =
    typeof weather === 'string' && Object.hasOwn(warmthForWeather, weather) ? warmthForWeather[weather] : null;
  const weatherMatches = okWarmth
    ? items.filter((item) => !item.warmth || okWarmth.includes(String(item.warmth)))
    : [];
  const pool = weatherMatches.length > 0 ? weatherMatches : items;

  // 3. Of those, prefer items tagged with the chosen aesthetic.
  const wanted = typeof aesthetic === 'string' ? aesthetic.toLowerCase() : '';
  const styleMatches = pool.filter((item) => Array.isArray(item.tags) && item.tags.includes(wanted));

  // 4. Pick randomly from the best matches, so "shuffle" gives new outfits.
  return randomFrom(styleMatches.length > 0 ? styleMatches : pool);
}

// Decide between top + bottom and a dress.
// Without a mode, keep top/bottom/shoes unless the closet only has dresses.
function chooseType(closet: ClosetItem[], mode: unknown): OutfitType {
  if (mode === 'separates' || mode === 'dress') return mode;
  const has = (category: string) => closet.some((item) => item.category === category);
  return !has('top') && !has('bottom') && has('dress') ? 'dress' : 'separates';
}

// Build a whole outfit: a top + bottom or a dress, plus one pair of shoes.
// Slots that don't belong to the chosen type are null.
export function pickOutfit(closet: ClosetItem[], aesthetic?: unknown, weather?: unknown, mode?: unknown): PickedOutfit {
  const type = chooseType(closet, mode);
  return {
    type,
    top: type === 'separates' ? pickItem(closet, 'top', aesthetic, weather) : null,
    bottom: type === 'separates' ? pickItem(closet, 'bottom', aesthetic, weather) : null,
    dress: type === 'dress' ? pickItem(closet, 'dress', aesthetic, weather) : null,
    shoes: pickItem(closet, 'shoes', aesthetic, weather),
  };
}
