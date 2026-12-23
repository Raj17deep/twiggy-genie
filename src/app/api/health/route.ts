import { json } from "@/lib/http";
import { storeKind } from "@/lib/store";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET() {
  return json({ ok: true, service: "twiggy-genie", store: storeKind(), time: new Date().toISOString() });
}
