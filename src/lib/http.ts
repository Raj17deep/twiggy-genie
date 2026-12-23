import { userFromRequest } from "./auth";
import { ToolError, type User } from "./types";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(data, { status, headers });
}

export function errorResponse(e: unknown) {
  if (e instanceof ToolError) {
    const status = e.code === "NOT_FOUND" ? 404
      : e.code === "INVALID_ARGUMENTS" || e.code === "INVALID_QTY" ? 400
      : 422;
    return json(e.toJSON(), status);
  }
  console.error(e);
  return json({ error: { code: "INTERNAL", message: "Internal error" } }, 500);
}

export async function requireUser(req: Request): Promise<User | Response> {
  const user = await userFromRequest(req);
  if (!user) {
    return json(
      { error: { code: "UNAUTHORIZED", message: "Sign in or pass a bearer token." } },
      401,
    );
  }
  return user;
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}
