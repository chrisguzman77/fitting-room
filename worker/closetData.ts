import { clip } from './darling';

// What the cloud closet stores for a piece of clothing, a Lookbook look and a My Week plan.
// A phone's old closet moves into the account once, and one refused record would stop that move every
// time, so an optional field that is too long or the wrong type is clipped, emptied or left out instead.
// Only what a record can't do without is refused (clean*() returns null, which the routes answer with a 400):
// an object with a valid id, plus an item's category and a plan's date. Unknown fields are dropped.

const CATEGORIES = ['top', 'bottom', 'dress', 'shoes', 'accessory'] as const;
const WARMTHS = ['light', 'medium', 'warm'] as const;
// The categories a person can make subcategories under (accessories have none).
export const SUBCATEGORY_CATEGORIES = ['top', 'bottom', 'dress', 'shoes'] as const;
// Per piece of clothing.
export const MAX_SUBCATEGORIES = 10;
export const MAX_SUBCATEGORY_NAME = 30;
const MAX_TAGS = 10;
const MAX_ACCESSORIES = 10;
// Enough for any ISO time, e.g. 2026-12-20T09:00:00.000Z.
const MAX_TIME_LENGTH = 40;

// No slash, so an id can't reach into another part of a photo's KV key.
const ID = /^[A-Za-z0-9_.:-]{1,100}$/;

export interface Outfit {
  type: 'separates' | 'dress';
  top: string | null;
  bottom: string | null;
  dress: string | null;
  shoes: string | null;
  accessories: string[];
}

export interface Item {
  id: string;
  name: string;
  category: (typeof CATEGORIES)[number];
  color: string;
  warmth: (typeof WARMTHS)[number] | null;
  tags: string[];
  // Ids of the person's subcategories of this piece's own category.
  subcategories: string[];
  backgroundRemoved?: boolean;
  cropped?: boolean;
  // Set by the server (milliseconds) each time an edit replaces the photo.
  photoVersion?: number;
}

export interface Subcategory {
  id: string;
  category: (typeof SUBCATEGORY_CATEGORIES)[number];
  name: string;
}

export interface Look {
  id: string;
  itemIds: Outfit;
  aesthetic: string;
  weather: string;
  name?: string;
  darling?: { request: string; explanation: string };
  savedAt: string;
}

export interface Plan {
  id: string;
  date: string;
  occasion: string;
  notes: string;
  outfit: Outfit;
  lookId?: string;
  createdAt?: string;
  updatedAt?: string;
}

type Data = Record<string, unknown>;

export function isId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function isData(value: unknown): value is Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return allowed.includes(value as T);
}

// A valid ISO time string, or undefined.
function time(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_TIME_LENGTH && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

// A real calendar day as YYYY-MM-DD (not 2026-02-31).
function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

const slot = (value: unknown): string | null => (isId(value) ? value : null);

// The same shape as src/outfit.js's normalizeOutfit(), with anything that isn't an id left empty.
function cleanOutfit(value: unknown): Outfit {
  const outfit = isData(value) ? value : {};
  // Looks saved before dresses existed have no type, so they are separates.
  const type = outfit.type === 'dress' || (!outfit.type && outfit.dress) ? 'dress' : 'separates';
  const accessories = Array.isArray(outfit.accessories) ? outfit.accessories.filter(isId) : [];
  return {
    type,
    top: type === 'separates' ? slot(outfit.top) : null,
    bottom: type === 'separates' ? slot(outfit.bottom) : null,
    dress: type === 'dress' ? slot(outfit.dress) : null,
    shoes: slot(outfit.shoes),
    accessories: [...new Set(accessories)].slice(0, MAX_ACCESSORIES),
  };
}

export function cleanItem(raw: unknown): Item | null {
  if (!isData(raw) || !isId(raw.id) || !isOneOf(raw.category, CATEGORIES)) return null;
  const item: Item = {
    id: raw.id,
    name: clip(raw.name, 80),
    category: raw.category,
    color: clip(raw.color, 40),
    warmth: isOneOf(raw.warmth, WARMTHS) ? raw.warmth : null,
    // An old closet screen saved tags as typed text, so anything but a list counts as none.
    tags: (Array.isArray(raw.tags) ? raw.tags : []).map((tag) => clip(tag, 30)).filter(Boolean).slice(0, MAX_TAGS),
    // Old pieces have none. Whether each id exists is the route's job: it needs the database.
    subcategories: [...new Set((Array.isArray(raw.subcategories) ? raw.subcategories : []).filter(isId))].slice(0, MAX_SUBCATEGORIES),
  };
  for (const flag of ['backgroundRemoved', 'cropped'] as const) {
    if (typeof raw[flag] === 'boolean') item[flag] = raw[flag];
  }
  if (typeof raw.photoVersion === 'number' && Number.isSafeInteger(raw.photoVersion) && raw.photoVersion > 0) {
    item.photoVersion = raw.photoVersion;
  }
  return item;
}

// A subcategory's name as the server keeps it (the rename route uses the same rule).
export const cleanSubcategoryName = (value: unknown): string => clip(value, MAX_SUBCATEGORY_NAME);

export function cleanSubcategory(raw: unknown): Subcategory | null {
  if (!isData(raw) || !isId(raw.id) || !isOneOf(raw.category, SUBCATEGORY_CATEGORIES)) return null;
  const name = cleanSubcategoryName(raw.name);
  return name ? { id: raw.id, category: raw.category, name } : null;
}

export function cleanLook(raw: unknown): Look | null {
  if (!isData(raw) || !isId(raw.id)) return null;
  const look: Look = {
    id: raw.id,
    itemIds: cleanOutfit(raw.itemIds),
    aesthetic: clip(raw.aesthetic, 80),
    weather: clip(raw.weather, 40),
    savedAt: time(raw.savedAt) ?? new Date().toISOString(),
  };
  if (typeof raw.name === 'string') look.name = clip(raw.name, 40);
  if (isData(raw.darling)) {
    look.darling = { request: clip(raw.darling.request, 600), explanation: clip(raw.darling.explanation, 3000) };
  }
  return look;
}

export function cleanPlan(raw: unknown): Plan | null {
  if (!isData(raw) || !isId(raw.id) || !isDate(raw.date)) return null;
  const plan: Plan = {
    id: raw.id,
    date: raw.date,
    occasion: clip(raw.occasion, 80),
    notes: clip(raw.notes, 300),
    outfit: cleanOutfit(raw.outfit),
  };
  if (isId(raw.lookId)) plan.lookId = raw.lookId;
  const createdAt = time(raw.createdAt);
  const updatedAt = time(raw.updatedAt);
  if (createdAt) plan.createdAt = createdAt;
  if (updatedAt) plan.updatedAt = updatedAt;
  return plan;
}
