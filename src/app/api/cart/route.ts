import { errorResponse, json, readJson, requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  return json(await svc.viewCart(user));
}
// POST {action: "add"|"update"|"remove"|"clear", dish_id, qty}
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const b = await readJson(req);
  try {
    switch (b.action) {
      case "add": return json(await svc.addToCart(user, String(b.dish_id), Number(b.qty ?? 1)));
      case "update": return json(await svc.updateCartItem(user, String(b.dish_id), Number(b.qty)));
      case "remove": return json(await svc.removeFromCart(user, String(b.dish_id)));
      case "clear": return json(await svc.clearCart(user));
      default: return json({ error: { code: "INVALID_ACTION", message: "action must be add|update|remove|clear" } }, 400);
    }
  } catch (e) { return errorResponse(e); }
}
