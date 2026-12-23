// One-click demo logins so testers never face a signup wall (incognito-safe).
import { DEMO_USERS, createUserWithProfile, sessionCookie } from "@/lib/auth";
import { json, readJson } from "@/lib/http";
import { getStore } from "@/lib/store";
import { publicUser } from "@/lib/types";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const b = await readJson(req);
  const demo = DEMO_USERS.find((d) => d.kind === b.kind) ?? DEMO_USERS[0];
  let user = await getStore().getUserByEmail(demo.email);
  if (!user) {
    user = await createUserWithProfile(demo.email, "demo-password-not-secret", demo);
  }
  const token = await getStore().createToken(user.id, "session");
  return json({ user: publicUser(user), token }, 200, { "Set-Cookie": sessionCookie(token) });
}
