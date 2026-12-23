import { json, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  return json(await svc.listOrders(user));
}
