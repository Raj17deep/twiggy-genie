// Genie chat API. JSON by default; SSE streaming (tool trace events, then
// the reply) when ?stream=1 or Accept: text/event-stream (G1).
import { handleChat } from "@/lib/agent";
import { errorResponse, json, readJson, requireUser } from "@/lib/http";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const b = await readJson(req);
  const message = String(b.message ?? "").trim();
  if (!message) return json({ error: { code: "EMPTY_MESSAGE", message: "message is required" } }, 400);
  const sessionId = typeof b.session_id === "string" ? b.session_id : undefined;
  const wantsStream = new URL(req.url).searchParams.get("stream") === "1"
    || (req.headers.get("accept") ?? "").includes("text/event-stream");
  try {
    const result = await handleChat(user, sessionId, message);
    if (!wantsStream) return json(result);
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const entry of result.tool_trace) {
          controller.enqueue(encoder.encode(`event: tool\ndata: ${JSON.stringify(entry)}\n\n`));
        }
        // Stream the reply in word chunks for a readable typing effect.
        const words = result.reply.split(" ");
        for (let i = 0; i < words.length; i += 6) {
          controller.enqueue(encoder.encode(
            `event: token\ndata: ${JSON.stringify({ text: words.slice(i, i + 6).join(" ") + " " })}\n\n`));
        }
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify(result)}\n\n`));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
    });
  } catch (e) { return errorResponse(e); }
}
