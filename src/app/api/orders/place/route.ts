import { errorResponse, json, readJson, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const b = await readJson(req);
  try {
    return json(await svc.placeOrder(user, {
      confirmation_id: typeof b.confirmation_id === "string" ? b.confirmation_id : undefined,
      high_value_confirmed: b.high_value_confirmed === true,
      budget_override_confirmed: b.budget_override_confirmed === true,
    }));
  } catch (e) { return errorResponse(e); }
}
