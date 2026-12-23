import { json } from "@/lib/http";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST() {
  return json({ ok: true }, 200, { "Set-Cookie": "tg_session=; Path=/; HttpOnly; Max-Age=0" });
}
