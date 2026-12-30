// ============================================================
// コードの手続きの cookie (実モードだけ)。手続きの状態はこの暗号化 cookie だけに置く (表・lease・結果の履歴は持たない)。
// 中身を変えるのは (a) 初回の送信 (gen 0) と (b) 送信の成立 (gen+1、新しい flow と csrf) だけ。提出の成功で消す。
// 長さは登録の有無・permit の結果・Kratos の結果で変わらないように、封印の前に固定長へ詰める。
// ============================================================

import { createHash } from "node:crypto";
import { getCookieValue, sealCookie, setCookieHeader, unsealCookie } from "@shuttlepub/auth-bun";

export const LOGIN_PROCEDURE_COOKIE = "emumet_auth_login";

const COOKIE_PATH = "/auth";
const MAX_AGE_SECONDS = 3600;
const PLAINTEXT_BYTES = 1536;

export type LoginProcedure = {
  readonly v: 1;
  readonly purpose: "login";
  /** 正規化したアドレスの SHA-256。提出・再送の宛先が同じかを確かめる。 */
  readonly rcpt: string;
  /** 0 は成立した flow がない。 */
  readonly gen: number;
  readonly flowId: string;
  /** Kratos の flow の expires_at (そのままの文字列。なければ空)。 */
  readonly flowExpiresAt: string;
  /** Kratos の csrf cookie (`名前=値`)。ブラウザには渡さない。 */
  readonly csrfCookie: string;
  /** flow の `csrf_token`。 */
  readonly csrfToken: string;
  /** 手続きを始めた時刻 (ms)。 */
  readonly issuedAt: number;
};

/** 封印と開封 (試験では固定の鍵に差し替える)。 */
export type CookieCodec = { readonly seal: typeof sealCookie; readonly unseal: typeof unsealCookie };
export const cookieCodec: CookieCodec = { seal: sealCookie, unseal: unsealCookie };

export function recipientHash(recipient: string): string {
  return createHash("sha256").update(recipient).digest("hex");
}

export function newLoginProcedure(recipient: string, now: number): LoginProcedure {
  return { v: 1, purpose: "login", rcpt: recipientHash(recipient), gen: 0, flowId: "", flowExpiresAt: "", csrfCookie: "", csrfToken: "", issuedAt: now };
}

/** 固定長に詰めた平文 (JSON にすると常に PLAINTEXT_BYTES)。 */
export function padded(procedure: LoginProcedure): LoginProcedure & { readonly pad: string } {
  const bare = Buffer.byteLength(JSON.stringify({ ...procedure, pad: "" }));
  if (bare > PLAINTEXT_BYTES) throw new Error("procedure cookie exceeds the fixed length");
  return { ...procedure, pad: "0".repeat(PLAINTEXT_BYTES - bare) };
}

export async function loginProcedureCookie(procedure: LoginProcedure, codec: CookieCodec = cookieCodec): Promise<string> {
  return setCookieHeader(LOGIN_PROCEDURE_COOKIE, await codec.seal(padded(procedure)), { maxAge: MAX_AGE_SECONDS, path: COOKIE_PATH });
}

export function clearLoginProcedureCookie(): string {
  return setCookieHeader(LOGIN_PROCEDURE_COOKIE, "", { maxAge: 0, path: COOKIE_PATH });
}

/** この宛先の手続き。ない・封印が解けない・同名が複数・用途や宛先が違うときは null (「手続きなし」)。 */
export async function readLoginProcedure(req: Request, recipient: string, codec: CookieCodec = cookieCodec): Promise<LoginProcedure | null> {
  const value = getCookieValue(req, LOGIN_PROCEDURE_COOKIE);
  if (value === null) return null;
  const data = await codec.unseal<Partial<LoginProcedure> & { pad?: string }>(value);
  if (data === null || data.v !== 1 || data.purpose !== "login" || data.rcpt !== recipientHash(recipient)) return null;
  const { pad: _pad, ...procedure } = data;
  return procedure as LoginProcedure;
}
