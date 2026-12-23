import { errorResponse, json, readJson, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const b = await readJson(req);
  try { return json(await svc.previewOrder(user, typeof b.address === "string" ? b.address : undefined)); }
  catch (e) { return errorResponse(e); }
}
