// ============================================================
// BFF の経路から Emumet を呼ぶときの app session (世代の確認と、期限が近いときの refresh は adapter が行う)。
// ============================================================

import type { SessionAdapter } from "@shuttlepub/auth-bun";

export type AppAccess = {
  readonly accessToken: string;
  /** refresh したときの session cookie (応答に付ける)。 */
  readonly setCookies: readonly string[];
};

export async function appAccessOf(req: Request, adapter: SessionAdapter<{ accessToken: string }>): Promise<AppAccess | null> {
  const session = await adapter.getSession(req);
  if (session === null) return null;
  const outcome = await adapter.refreshSessionIfNeeded(session);
  if (outcome.kind === "refresh-failed-expired") return null;
  return { accessToken: outcome.accessToken, setCookies: outcome.kind === "refreshed" ? [outcome.sessionCookieHeader] : [] };
}
