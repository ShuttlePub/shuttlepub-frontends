// ============================================================
// 2 段目が必要で OAuth が拒まれたときの再開。戻り先は OAuth の開始で `safeReturnTo` を通った値を、
// 同じ暗号化 cookie (`ratcap_oauth`) に残して引き継ぐ (URL には載せない)。
// ============================================================

import { OAUTH_COOKIE_NAME, sealCookie, setCookieHeader, safeReturnTo } from "@shuttlepub/auth-bun";

const RESUME_TTL_SECONDS = 600;

export type OAuthResume = {
  readonly resume: true;
  readonly returnTo: string;
  readonly gen: string;
  readonly expiresAt: number;
};

/** 期限は元の認可の期限と now + 600 秒の早い方。 */
export function resumeFrom(pending: { readonly returnTo: string; readonly gen?: string; readonly expiresAt: number }, now: number): OAuthResume {
  return { resume: true, returnTo: pending.returnTo, gen: pending.gen ?? "", expiresAt: Math.min(pending.expiresAt, now + RESUME_TTL_SECONDS) };
}

export async function setResumeCookie(headers: Headers, resume: OAuthResume, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  headers.append("Set-Cookie", setCookieHeader(OAUTH_COOKIE_NAME, await sealCookie(resume), { maxAge: Math.max(resume.expiresAt - now, 0) }));
}

/** 今の世代で期限内の再開の戻り先。なければ null。 */
export function resumeReturnTo(cookie: unknown, generation: string | null, now: number): string | null {
  const data = cookie as Partial<OAuthResume> | null;
  if (data?.resume !== true || generation === null || data.gen !== generation) return null;
  if (typeof data.returnTo !== "string" || typeof data.expiresAt !== "number" || data.expiresAt < now) return null;
  return safeReturnTo(data.returnTo);
}
