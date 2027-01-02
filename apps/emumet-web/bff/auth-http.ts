// ============================================================
// /auth/* の JSON の要求と応答の共通部分。
// ============================================================

export async function jsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await req.json();
    return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function respond(status: number, body: unknown, setCookies: readonly string[] = []): Response {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

export const badRequest = (): Response => respond(400, { error: "invalid_request" });
export const invalidCode = (setCookies: readonly string[] = []): Response => respond(400, { error: "invalid_code" }, setCookies);
export const unavailable = (setCookies: readonly string[] = []): Response => respond(503, { error: "temporarily_unavailable" }, setCookies);

const MAX_CODE_LENGTH = 64;

export function codeOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return value === "" || value.length > MAX_CODE_LENGTH ? null : value;
}
