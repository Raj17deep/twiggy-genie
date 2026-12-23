import { createUserWithProfile, sessionCookie } from "@/lib/auth";
import { json, readJson } from "@/lib/http";
import { getStore } from "@/lib/store";
import { DIETS, publicUser, type Diet } from "@/lib/types";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const b = await readJson(req);
  const email = String(b.email ?? "").trim();
  const password = String(b.password ?? "");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || password.length < 6) {
    return json({ error: { code: "INVALID_INPUT", message: "Valid email and a password of 6+ characters required." } }, 400);
  }
  if (await getStore().getUserByEmail(email)) {
    return json({ error: { code: "EMAIL_TAKEN", message: "Account already exists; sign in instead." } }, 409);
  }
  const diet = DIETS.includes(b.diet as Diet) ? (b.diet as Diet) : "nonveg";
  const user = await createUserWithProfile(email, password, {
    name: typeof b.name === "string" ? b.name : undefined,
    address: typeof b.address === "string" ? b.address : undefined,
    city: typeof b.city === "string" ? b.city : undefined,
    diet,
    allergens: Array.isArray(b.allergens) ? b.allergens.filter((a): a is string => typeof a === "string") : [],
    budget: typeof b.budget === "number" ? b.budget : undefined,
  });
  const token = await getStore().createToken(user.id, "session");
  return json({ user: publicUser(user), token }, 201, { "Set-Cookie": sessionCookie(token) });
}
