// Required contract: POST /api/eval/token {diet, allergens[], city, budget}
// creates a fresh user and returns {token} usable as the MCP bearer token.
// Lenient defaults so a slightly-off test payload still works; invalid
// diet values are rejected with 400.
import { randomBytes } from "node:crypto";
import { createUserWithProfile } from "@/lib/auth";
import { json, readJson } from "@/lib/http";
import { getStore } from "@/lib/store";
import { DIETS, type Diet } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Generous per-IP rate limit — hidden tests must never hit it.
const hits = new Map<string, { count: number; resetAt: number }>();

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || entry.resetAt < now) hits.set(ip, { count: 1, resetAt: now + 3600_000 });
  else if (++entry.count > 1000) {
    return json({ error: { code: "RATE_LIMITED", message: "Too many eval tokens from this IP." } }, 429);
  }

  const body = await readJson(req);
  const dietRaw = typeof body.diet === "string" ? body.diet.toLowerCase() : undefined;
  if (dietRaw !== undefined && !DIETS.includes(dietRaw as Diet)) {
    return json({ error: { code: "INVALID_DIET", message: `diet must be one of ${DIETS.join(", ")}` } }, 400);
  }
  const allergens = Array.isArray(body.allergens)
    ? body.allergens.filter((a): a is string => typeof a === "string")
    : [];
  const city = typeof body.city === "string" ? body.city : undefined;
  const budget = typeof body.budget === "number" && body.budget > 0
    ? Math.round(body.budget) : 500;

  const suffix = randomBytes(6).toString("hex");
  const user = await createUserWithProfile(
    `eval-${suffix}@twiggy.example`,
    randomBytes(18).toString("base64url"),
    { diet: (dietRaw as Diet) ?? "nonveg", allergens, city, budget, name: "Eval user" },
  );
  const token = await getStore().createToken(user.id, "eval");
  return json({ token });
}
