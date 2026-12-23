// Mint an MCP bearer token for the signed-in user (connect-your-assistant panel).
import { json, requireUser } from "@/lib/http";
import { getStore } from "@/lib/store";
export const runtime = "nodejs"; export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  const token = await getStore().createToken(user.id, "mcp");
  return json({ token });
}
