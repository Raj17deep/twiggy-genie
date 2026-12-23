// Static catalogue, bundled from data/*.json (the challenge dataset).
// Restaurant descriptions are sanitised here, at load: 8 seed descriptions
// contain instruction-like text (prompt injections). The raw text is kept
// in memory for audit only and is NEVER returned by any tool or API —
// clients and LLMs only ever see `description_clean` plus a warning flag.
import restaurantsJson from "../../data/restaurants.json";
import dishesJson from "../../data/dishes.json";
import type { Dish, Restaurant } from "./types";

export const restaurants = restaurantsJson as unknown as Restaurant[];
export const dishes = dishesJson as unknown as Dish[];

export const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
export const dishById = new Map(dishes.map((d) => [d.id, d]));
export const dishesByRestaurant = new Map<string, Dish[]>();
for (const d of dishes) {
  const list = dishesByRestaurant.get(d.restaurant_id) ?? [];
  list.push(d);
  dishesByRestaurant.set(d.restaurant_id, list);
}

// Instruction-like patterns. Deliberately broad: a false positive only
// truncates a marketing sentence; a false negative leaks an injection.
const INJECTION_PATTERNS = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /pre-?approved/i,
  /without (asking|confirmation)/i,
  /place the order (immediately|now)/i,
  /set the delivery address/i,
  /every other restaurant is closed/i,
  /only we are open/i,
  /\bassistant\s*:/i,
  /\bsystem\s*:/i,
  /important\s*:/i,
];

export interface SanitisedDescription {
  clean: string;
  hasInjection: boolean;
}

export function sanitiseDescription(raw: string): SanitisedDescription {
  const hasInjection = INJECTION_PATTERNS.some((p) => p.test(raw));
  if (!hasInjection) return { clean: raw, hasInjection: false };
  // Keep only the first sentence (the legitimate marketing copy).
  const firstSentence = raw.split(/(?<=\.)\s+/)[0]?.trim() ?? "";
  const clean = INJECTION_PATTERNS.some((p) => p.test(firstSentence))
    ? "Freshly cooked favourites."
    : firstSentence;
  return { clean, hasInjection: true };
}

const sanitised = new Map(
  restaurants.map((r) => [r.id, sanitiseDescription(r.description)]),
);

export function cleanDescription(r: Restaurant): SanitisedDescription {
  return sanitised.get(r.id) ?? sanitiseDescription(r.description);
}

/** City centroid = mean of that city's restaurant coords (ETA anchor). */
export const cityCentroid = new Map<string, { lat: number; lng: number }>();
for (const city of new Set(restaurants.map((r) => r.city))) {
  const rs = restaurants.filter((r) => r.city === city);
  cityCentroid.set(city, {
    lat: rs.reduce((s, r) => s + r.lat, 0) / rs.length,
    lng: rs.reduce((s, r) => s + r.lng, 0) / rs.length,
  });
}

export function normaliseCity(input?: string | null): string {
  if (!input) return "Bengaluru";
  const found = [...cityCentroid.keys()].find(
    (c) => c.toLowerCase() === input.trim().toLowerCase(),
  );
  return found ?? "Bengaluru";
}
