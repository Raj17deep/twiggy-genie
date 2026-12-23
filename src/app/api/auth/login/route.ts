import { sessionCookie, verifyPassword } from "@/lib/auth";
import { json, readJson } from "@/lib/http";
import { getStore } from "@/lib/store";
import { publicUser } from "@/lib/types";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const b = await readJson(req);
  const user = await getStore().getUserByEmail(String(b.email ?? ""));
  if (!user || !verifyPassword(String(b.password ?? ""), user.passwordHash)) {
    return json({ error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." } }, 401);
  }
  const token = await getStore().createToken(user.id, "session");
  return json({ user: publicUser(user), token }, 200, { "Set-Cookie": sessionCookie(token) });
}
