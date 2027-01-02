// ============================================================
// メールのコードの新規登録 (実モード): `/auth/registration/*`。
// 手続きは `emumet_auth_registration` の cookie だけに置く。登録済みのアドレスでも画面・応答・cookie の長さは同じで、
// コードの代わりに Emumet が案内メールを送る (bff/auth-code.ts)。
// ============================================================

import { csrfCheck } from "@shuttlepub/auth-bun";
import { newGenerationCookie } from "./auth-generation.ts";
import { kratosSetCookies, normalizeEmail, sendRegistrationCode, submitCode, type CodeDeps } from "./auth-code.ts";
import { badRequest, codeOf, invalidCode, jsonBody, respond, unavailable } from "./auth-http.ts";
import {
  clearProcedureCookie,
  newRegistrationProcedure,
  procedureCookie,
  readRegistrationProcedure,
  type CookieCodec,
  type RegistrationThen,
} from "./auth-proc-cookie.ts";
import { sourceHash } from "./client-source.ts";

const MAX_BOT_TOKEN_LENGTH = 2048;

export type RegistrationDeps = CodeDeps & {
  /** ログインの前の Kratos session を失効させる (ベストエフォート)。 */
  readonly revokeSession: (req: Request) => Promise<unknown>;
  /** 要求の送信元 (bff/client-source.ts)。決められなければ null。 */
  readonly clientSource: (req: Request, peer: string | null) => string | null;
  readonly codec?: CookieCodec;
  readonly mailFrom?: string;
  /** Turnstile のサイトキー (`TURNSTILE_SITE_KEY`)。あるときだけ送信の応答に入れ、画面が提出の直前に token を取る。 */
  readonly turnstileSiteKey?: string;
};

function thenOf(raw: unknown): RegistrationThen | null {
  return raw === "passkey" || raw === "done" ? raw : null;
}

async function send(req: Request, peer: string | null, deps: RegistrationDeps, resend: boolean): Promise<Response> {
  const data = await jsonBody(req);
  const recipient = normalizeEmail(data?.email);
  const then = resend ? null : thenOf(data?.then);
  if (recipient === null || (!resend && then === null)) return badRequest();
  const existing = resend ? await readRegistrationProcedure(req, recipient, deps.codec) : null;
  if (resend && existing === null) return respond(200, { restart: true });

  const source = deps.clientSource(req, peer);
  if (source === null) console.warn("registration source cannot be determined (check AUTH_TRUSTED_PROXY_IPS and X-Forwarded-For)");
  const now = deps.now ?? Date.now;
  const { state, procedure } = await sendRegistrationCode(
    deps,
    recipient,
    existing ?? newRegistrationProcedure(recipient, then!, now()),
    source === null ? null : sourceHash(source),
  );
  const body = {
    ...state,
    ...(deps.mailFrom ? { from: deps.mailFrom } : {}),
    ...(deps.turnstileSiteKey ? { site_key: deps.turnstileSiteKey } : {}),
  };
  return respond(200, body, [await procedureCookie(procedure, deps.codec)]);
}

async function verify(req: Request, deps: RegistrationDeps): Promise<Response> {
  const data = await jsonBody(req);
  const recipient = normalizeEmail(data?.email);
  const code = codeOf(data?.code);
  const botToken = data?.bot_token ?? "";
  if (recipient === null || code === null || typeof botToken !== "string" || botToken.length > MAX_BOT_TOKEN_LENGTH) return badRequest();
  const procedure = await readRegistrationProcedure(req, recipient, deps.codec);
  if (procedure === null || procedure.gen === 0) return invalidCode();
  // transient_payload は BFF が組み立てる (Emumet の probe の値などをブラウザから通さない)
  const result = await submitCode(deps, recipient, code, procedure, botToken === "" ? undefined : { bot_token: botToken });
  if (result.kind === "unknown") return unavailable();
  if (result.kind === "invalid") return invalidCode(result.procedure === null ? [] : [await procedureCookie(result.procedure, deps.codec)]);

  await deps.revokeSession(req);
  return respond(200, { next: "oauth", then: procedure.then }, [clearProcedureCookie("registration"), ...kratosSetCookies(result.response), newGenerationCookie()]);
}

export async function handleRegistration(req: Request, pathname: string, peer: string | null, deps: RegistrationDeps): Promise<Response | null> {
  if (req.method !== "POST") return null;
  const route =
    pathname === "/auth/registration/code" ? () => send(req, peer, deps, false)
    : pathname === "/auth/registration/code/resend" ? () => send(req, peer, deps, true)
    : pathname === "/auth/registration/code/verify" ? () => verify(req, deps)
    : null;
  if (route === null) return null;
  return csrfCheck(req) ?? (await route());
}
