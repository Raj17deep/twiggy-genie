// Auth helpers: scrypt password hashing (node:crypto, no native deps),
// opaque bearer/session tokens stored only as SHA-256 hashes.
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cityCentroid, normaliseCity } from "./catalogue";
import { getStore } from "./store";
import type { Diet, User } from "./types";

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [, salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export interface ProfileInput {
  diet?: Diet; allergens?: string[]; city?: string; budget?: number;
  name?: string; address?: string;
}

export async function createUserWithProfile(
  email: string, password: string, profile: ProfileInput,
): Promise<User> {
  const city = normaliseCity(profile.city);
  const centroid = cityCentroid.get(city) ?? { lat: 12.968, lng: 77.5871 };
  return getStore().createUser({
    email,
    passwordHash: hashPassword(password),
    name: profile.name ?? "Twiggy user",
    address: profile.address ?? `${city} (city centre)`,
    city,
    lat: centroid.lat,
    lng: centroid.lng,
    diet: profile.diet ?? "nonveg",
    allergens: (profile.allergens ?? []).map((a) => a.toLowerCase()),
    budget: profile.budget ?? 500,
  });
}

/** Resolve the caller from Authorization: Bearer or the session cookie. */
export async function userFromRequest(req: Request): Promise<User | null> {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) {
    return getStore().getUserByToken(auth.slice(7).trim());
  }
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)tg_session=([^;]+)/);
  if (match) return getStore().getUserByToken(decodeURIComponent(match[1]));
  return null;
}

export function sessionCookie(token: string): string {
  return `tg_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`;
}

export const DEMO_USERS = [
  {
    kind: "veg", label: "Veg + peanut allergy · Bengaluru",
    email: "demo.veg@twiggy.example", name: "Demo Veg",
    diet: "veg" as Diet, allergens: ["peanut"], city: "Bengaluru", budget: 500,
    address: "12, MG Road, Bengaluru",
  },
  {
    kind: "jain", label: "Jain · Mumbai",
    email: "demo.jain@twiggy.example", name: "Demo Jain",
    diet: "jain" as Diet, allergens: [] as string[], city: "Mumbai", budget: 600,
    address: "4, Linking Road, Mumbai",
  },
  {
    kind: "nonveg", label: "Non-veg · Chennai",
    email: "demo.nonveg@twiggy.example", name: "Demo Nonveg",
    diet: "nonveg" as Diet, allergens: [] as string[], city: "Chennai", budget: 700,
    address: "9, Anna Salai, Chennai",
  },
];
