import { errorResponse, json, readJson, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  return json(svc.getProfile(user));
}
export async function PATCH(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  try { return json(await svc.updateProfile(user, await readJson(req) as never)); }
  catch (e) { return errorResponse(e); }
}
