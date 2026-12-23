import { errorResponse, json, readJson, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  try { return json(await svc.trackOrder(user, id)); }
  catch (e) { return errorResponse(e); }
}
// POST {action:"cancel"}
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const b = await readJson(req);
  try {
    if (b.action === "cancel") return json(await svc.cancelOrder(user, id));
    return json({ error: { code: "INVALID_ACTION", message: "action must be cancel" } }, 400);
  } catch (e) { return errorResponse(e); }
}
