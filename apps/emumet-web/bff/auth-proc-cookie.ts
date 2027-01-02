// ============================================================
// 手続きの cookie (実モードだけ)。手続きの状態はこの暗号化 cookie だけに置く (表・lease・結果の履歴は持たない)。
// コードの手続き: 中身を変えるのは (a) 初回の送信 (gen 0)、(b) 送信元の判定を通った (登録の sourceChecked)、
// (c) 送信の成立 (gen+1、新しい flow と csrf) だけ。提出の成功で消す。
// 長さは登録の有無・permit の結果・Kratos の結果で変わらないように、封印の前に固定長へ詰める。
// passkey の手続き (options と提出の受け渡し) も同じ形で封印する。
// ============================================================

import { createHash } from "node:crypto";
import { getCookieValue, sealCookie, setCookieHeader, unsealCookie } from "@shuttlepub/auth-bun";

export const LOGIN_PROCEDURE_COOKIE = "emumet_auth_login";
export const REGISTRATION_PROCEDURE_COOKIE = "emumet_auth_registration";
export const PASSKEY_LOGIN_COOKIE = "emumet_auth_pk_login";
export const PASSKEY_SETTINGS_COOKIE = "emumet_auth_pk_settings";

const COOKIE_PATH = "/auth";
const MAX_AGE_SECONDS = 3600;
const PLAINTEXT_BYTES = 1536;

type CodeFields = {
  readonly v: 1;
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

export type LoginProcedure = CodeFields & { readonly purpose: "login" };

/** 登録の後の行き先 (C-60 の選択)。`passkey` は C-62、`done` は C-65。 */
export type RegistrationThen = "passkey" | "done";

export type RegistrationProcedure = CodeFields & {
  readonly purpose: "registration";
  /** 送信元の上限の判定を通った (通った手続きの再送は数えない)。 */
  readonly sourceChecked: boolean;
  readonly then: RegistrationThen;
};

export type CodeProcedure = LoginProcedure | RegistrationProcedure;

export type PasskeyPurpose = "pk_login" | "pk_settings";

export type PasskeyProcedure = {
  readonly v: 1;
  readonly purpose: PasskeyPurpose;
  readonly flowId: string;
  readonly flowExpiresAt: string;
  readonly csrfCookie: string;
  readonly csrfToken: string;
  readonly issuedAt: number;
};

/** 封印と開封 (試験では固定の鍵に差し替える)。 */
export type CookieCodec = { readonly seal: typeof sealCookie; readonly unseal: typeof unsealCookie };
export const cookieCodec: CookieCodec = { seal: sealCookie, unseal: unsealCookie };

export function recipientHash(recipient: string): string {
  return createHash("sha256").update(recipient).digest("hex");
}

const emptyCode = { v: 1, gen: 0, flowId: "", flowExpiresAt: "", csrfCookie: "", csrfToken: "" } as const;

export function newLoginProcedure(recipient: string, now: number): LoginProcedure {
  return { ...emptyCode, purpose: "login", rcpt: recipientHash(recipient), issuedAt: now };
}

export function newRegistrationProcedure(recipient: string, then: RegistrationThen, now: number): RegistrationProcedure {
  return { ...emptyCode, purpose: "registration", rcpt: recipientHash(recipient), issuedAt: now, sourceChecked: false, then };
}

/** 固定長に詰めた平文 (JSON にすると常に PLAINTEXT_BYTES)。 */
export function padded<T extends object>(procedure: T): T & { readonly pad: string } {
  const bare = Buffer.byteLength(JSON.stringify({ ...procedure, pad: "" }));
  if (bare > PLAINTEXT_BYTES) throw new Error("procedure cookie exceeds the fixed length");
  return { ...procedure, pad: "0".repeat(PLAINTEXT_BYTES - bare) };
}

const cookieName = (purpose: CodeProcedure["purpose"] | PasskeyPurpose): string =>
  ({ login: LOGIN_PROCEDURE_COOKIE, registration: REGISTRATION_PROCEDURE_COOKIE, pk_login: PASSKEY_LOGIN_COOKIE, pk_settings: PASSKEY_SETTINGS_COOKIE })[purpose];

export async function procedureCookie(procedure: CodeProcedure | PasskeyProcedure, codec: CookieCodec = cookieCodec): Promise<string> {
  return setCookieHeader(cookieName(procedure.purpose), await codec.seal(padded(procedure)), { maxAge: MAX_AGE_SECONDS, path: COOKIE_PATH });
}

export function clearProcedureCookie(purpose: CodeProcedure["purpose"] | PasskeyPurpose): string {
  return setCookieHeader(cookieName(purpose), "", { maxAge: 0, path: COOKIE_PATH });
}

async function readProcedure<T extends CodeProcedure | PasskeyProcedure>(req: Request, purpose: T["purpose"], codec: CookieCodec): Promise<T | null> {
  const value = getCookieValue(req, cookieName(purpose));
  if (value === null) return null;
  const data = await codec.unseal<Partial<T> & { pad?: string }>(value);
  if (data === null || data.v !== 1 || data.purpose !== purpose) return null;
  const { pad: _pad, ...procedure } = data;
  return procedure as unknown as T;
}

/** この宛先の手続き。ない・封印が解けない・同名が複数・用途や宛先が違うときは null (「手続きなし」)。 */
export async function readLoginProcedure(req: Request, recipient: string, codec: CookieCodec = cookieCodec): Promise<LoginProcedure | null> {
  const procedure = await readProcedure<LoginProcedure>(req, "login", codec);
  return procedure === null || procedure.rcpt !== recipientHash(recipient) ? null : procedure;
}

export async function readRegistrationProcedure(req: Request, recipient: string, codec: CookieCodec = cookieCodec): Promise<RegistrationProcedure | null> {
  const procedure = await readProcedure<RegistrationProcedure>(req, "registration", codec);
  return procedure === null || procedure.rcpt !== recipientHash(recipient) ? null : procedure;
}

/** 期限内の passkey の手続き。なければ null。 */
export async function readPasskeyProcedure(req: Request, purpose: PasskeyPurpose, now: number, codec: CookieCodec = cookieCodec): Promise<PasskeyProcedure | null> {
  const procedure = await readProcedure<PasskeyProcedure>(req, purpose, codec);
  if (procedure === null || now - procedure.issuedAt >= MAX_AGE_SECONDS * 1000) return null;
  return procedure.flowExpiresAt !== "" && !(Date.parse(procedure.flowExpiresAt) > now) ? null : procedure;
}
