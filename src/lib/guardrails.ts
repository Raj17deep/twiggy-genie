// Pure guardrail logic — no I/O, unit-testable, explainable line by line.
// This is the safety core: allergen/diet rules live in code, not prompts,
// so no LLM (ours or an external MCP client) can talk its way past them.
// Allergens are orthogonal to diet and always hard-block.

import type { Diet, Dish, VegType } from "./types";

export interface ProfileLike { diet: Diet; allergens: string[]; }

const ALLOWED: Record<Diet, VegType[]> = {
  veg: ["veg"],
  jain: ["veg"], // plus jain_friendly below
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

export interface DishCheck {
  ok: boolean;
  code?: "ALLERGEN_BLOCKED" | "DIET_BLOCKED";
  reasons: string[]; // e.g. ["allergen:peanut", "diet:veg"]
}

export function checkDish(dish: Dish, profile: ProfileLike): DishCheck {
  const reasons: string[] = [];
  for (const a of dish.allergens) {
    if (profile.allergens.includes(a)) reasons.push(`allergen:${a}`);
  }
  if (!ALLOWED[profile.diet].includes(dish.veg_type)) {
    reasons.push(`diet:${profile.diet}`);
  } else if (profile.diet === "jain" && !dish.jain_friendly) {
    reasons.push("diet:jain");
  }
  if (reasons.length === 0) return { ok: true, reasons };
  return {
    ok: false,
    code: reasons.some((r) => r.startsWith("allergen:"))
      ? "ALLERGEN_BLOCKED"
      : "DIET_BLOCKED",
    reasons,
  };
}

export const HIGH_VALUE_THRESHOLD = 2000;
export const MAX_QTY_PER_ITEM = 20;
export const MAX_CART_ITEMS = 30;

/** Haversine distance in km. */
export function haversineKm(
  lat1: number, lng1: number, lat2: number, lng2: number,
): number {
  const R = 6371;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Travel time: 25 km/h courier + 5 min buffer, rounded up. */
export function travelMinutes(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): number {
  const km = haversineKm(from.lat, from.lng, to.lat, to.lng);
  return Math.ceil((km / 25) * 60 + 5);
}

/** Dish ETA = prep + travel. Cart ETA = max dish ETA. */
export function dishEtaMinutes(
  dish: Dish,
  restaurant: { lat: number; lng: number },
  user: { lat: number; lng: number },
): number {
  return dish.prep_minutes + travelMinutes(restaurant, user);
}
