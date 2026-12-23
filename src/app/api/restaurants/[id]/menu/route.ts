import { errorResponse, json, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const q = new URL(req.url).searchParams;
  try {
    return json(svc.getMenu(user, id, {
      veg_only: q.get("veg_only") === "true",
      max_price: q.get("max_price") ? Number(q.get("max_price")) : undefined,
      query: q.get("query") ?? undefined,
    }));
  } catch (e) { return errorResponse(e); }
}
