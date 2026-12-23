// Commerce REST API (M2) — same service layer as MCP, two transports.
import { errorResponse, json, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const q = new URL(req.url).searchParams;
  const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined);
  try {
    return json(svc.searchRestaurants(user, {
      query: q.get("query") ?? undefined,
      dish_query: q.get("dish_query") ?? undefined,
      city: q.get("city") ?? undefined,
      cuisine: q.get("cuisine") ?? undefined,
      veg_only: q.get("veg_only") === "true",
      max_price: num("max_price"), min_rating: num("min_rating"),
      max_eta_minutes: num("max_eta_minutes"),
      spice_level_min: num("spice_level_min"),
      spice_level_max: num("spice_level_max"),
      include_closed: q.get("include_closed") === "true",
      limit: num("limit"),
    }));
  } catch (e) { return errorResponse(e); }
}
