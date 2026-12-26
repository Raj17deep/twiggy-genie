import { json } from "@/lib/http";
import { llmProvidersConfigured } from "@/lib/llm";
import { storeKind } from "@/lib/store";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET() {
  // Booleans only — never expose credential values.
  return json({
    ok: true, service: "twiggy-genie", store: storeKind(),
    llm: llmProvidersConfigured(), time: new Date().toISOString(),
  });
}
