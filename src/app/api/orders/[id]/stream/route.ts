// Live order tracking pushed into the chat (G3) via SSE.
import { requireUser } from "@/lib/http";
import * as svc from "@/lib/service";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let last = "";
      for (let i = 0; i < 90; i++) {
        try {
          const { order } = await svc.trackOrder(user, id);
          const payload = JSON.stringify(order);
          if (payload !== last) {
            last = payload;
            controller.enqueue(encoder.encode(`event: order\ndata: ${payload}\n\n`));
          }
          if (order.status === "DELIVERED" || order.status === "CANCELLED") break;
        } catch {
          controller.enqueue(encoder.encode(`event: error\ndata: {"code":"NOT_FOUND"}\n\n`));
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
  });
}
