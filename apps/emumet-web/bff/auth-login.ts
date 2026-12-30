// ============================================================
// メールのコードのログイン (実モード): `/auth/login/*`。
// session: flow にはブラウザの session cookie も refresh も付けず、新しい Kratos session を作る。
// 世代は Kratos が新しい session を作ったとき (コードの提出の成功) だけ発行し、2 段目では発行しない。
// ============================================================

import { CookieJar, csrfCheck, getCookieValue, kratosSessionCookie, OAUTH_COOKIE_NAME } from "@shuttlepub/auth-bun";
import { newGenerationCookie, currentGeneration } from "./auth-generation.ts";
import { createLoginFlow, kratosUrl, normalizeEmail, sendLoginCode, submitLoginCode, upstream, type CodeDeps } from "./auth-code.ts";
import { clearLoginProcedureCookie, cookieCodec, loginProcedureCookie, newLoginProcedure, readLoginProcedure, type CookieCodec } from "./auth-proc-cookie.ts";
import { loginAssurance, type AssuranceDeps, type LoginAssurance } from "./assurance.ts";
import { resumeReturnTo } from "./oauth-resume.ts";

export type LoginDeps = CodeDeps &
  AssuranceDeps & {
    /** ログインの前の Kratos session を失効させる (ベストエフォート)。 */
    readonly revokeSession: (req: Request) => Promise<unknown>;
    /** `ratcap_oauth` の中身 (再開の cookie を読む)。 */
    readonly readOAuthCookie?: (req: Request) => Promise<unknown>;
    readonly codec?: CookieCodec;
    /** 認証メールの差出人 (`AUTH_MAIL_FROM_ADDRESS`)。設定があるときだけ送信の応答に入れる。 */
    readonly mailFrom?: string;
  };

const MAX_CODE_LENGTH = 64;

async function readOAuthCookie(req: Request, codec: CookieCodec): Promise<unknown> {
  const value = getCookieValue(req, OAUTH_COOKIE_NAME);
  return value === null ? null : codec.unseal(value);
}

async function jsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await req.json();
    return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function codeOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return value === "" || value.length > MAX_CODE_LENGTH ? null : value;
}

function respond(status: number, body: unknown, setCookies: readonly string[] = []): Response {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

const badRequest = (): Response => respond(400, { error: "invalid_request" });
const invalidCode = (setCookies: readonly string[] = []): Response => respond(400, { error: "invalid_code" }, setCookies);
const unavailable = (): Response => respond(503, { error: "temporarily_unavailable" });

/** Kratos の応答が設定した `ory_kratos*` の cookie (csrf の cookie は渡さない)。 */
function kratosSetCookies(response: Response): string[] {
  const jar = new CookieJar();
  jar.ingest(response);
  const headers = new Headers();
  jar.applyToResponse(headers);
  return headers.getSetCookie();
}

async function send(req: Request, deps: LoginDeps, resend: boolean): Promise<Response> {
  const recipient = normalizeEmail((await jsonBody(req))?.email);
  if (recipient === null) return badRequest();
  const existing = resend ? await readLoginProcedure(req, recipient, deps.codec) : null;
  if (resend && existing === null) return respond(200, { restart: true });
  const now = deps.now ?? Date.now;
  const { state, procedure } = await sendLoginCode(deps, recipient, existing ?? newLoginProcedure(recipient, now()));
  // 差出人は配備ごとの固定値 (設定がなければ項目を出さない)
  const body = deps.mailFrom ? { ...state, from: deps.mailFrom } : state;
  return respond(200, body, [await loginProcedureCookie(procedure, deps.codec)]);
}

async function verify(req: Request, deps: LoginDeps): Promise<Response> {
  const data = await jsonBody(req);
  const recipient = normalizeEmail(data?.email);
  const code = codeOf(data?.code);
  if (recipient === null || code === null) return badRequest();
  const procedure = await readLoginProcedure(req, recipient, deps.codec);
  if (procedure === null || procedure.gen === 0) return invalidCode();
  const result = await submitLoginCode(deps, recipient, code, procedure);
  if (result.kind === "unknown") return unavailable();
  if (result.kind === "invalid") return invalidCode(result.procedure === null ? [] : [await loginProcedureCookie(result.procedure, deps.codec)]);

  await deps.revokeSession(req);
  // 2 段目の要否は Emumet が判定する。答えが得られなければ認可へ進み、認可の時の判定に任せる
  const assurance = await loginAssurance(deps, result.session);
  const body: { next: LoginAssurance["next"] } | LoginAssurance = assurance.status === 200 ? assurance.body : { next: "authorize" };
  return respond(200, body, [clearLoginProcedureCookie(), ...kratosSetCookies(result.response), newGenerationCookie()]);
}

async function secondStep(req: Request, deps: LoginDeps): Promise<Response> {
  const data = await jsonBody(req);
  const method = data?.method;
  const code = codeOf(data?.code);
  if ((method !== "totp" && method !== "lookup_secret") || code === null) return badRequest();

  const session = kratosSessionCookie(req);
  if (session === null) return respond(409, { error: "no_second_step" });
  const assurance = await loginAssurance(deps, session);
  if (assurance.status === 503) return unavailable();
  if (assurance.status !== 200 || assurance.body.next !== "second_step" || !assurance.body.second_step_methods.includes(method)) {
    return respond(409, { error: "no_second_step" });
  }

  const flow = await createLoginFlow(deps, "?aal=aal2", session);
  if (flow === null) return unavailable();
  const result = await upstream(deps, kratosUrl(deps, `/self-service/login?flow=${encodeURIComponent(flow.id)}`), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: `${session}; ${flow.csrfCookie}` },
    body: JSON.stringify({ method, [method === "totp" ? "totp_code" : "lookup_secret"]: code, csrf_token: flow.csrfToken }),
  });
  if (result === null || result.response.status >= 500) return unavailable();
  if (!result.response.ok) return invalidCode();

  const oauth = deps.readOAuthCookie ? await deps.readOAuthCookie(req) : await readOAuthCookie(req, deps.codec ?? cookieCodec);
  const nowSeconds = Math.floor((deps.now ?? Date.now)() / 1000);
  const next = resumeReturnTo(oauth, currentGeneration(req), nowSeconds) === null ? "authorize" : "resume";
  return respond(200, { next }, kratosSetCookies(result.response));
}

async function next(req: Request, deps: LoginDeps): Promise<Response> {
  const session = kratosSessionCookie(req);
  if (session === null) return respond(401, { error: "identity_session_missing" });
  const assurance = await loginAssurance(deps, session);
  if (assurance.status === 401) return respond(401, { error: "identity_session_missing" });
  return assurance.status === 200 ? respond(200, assurance.body) : unavailable();
}

export async function handleLogin(req: Request, pathname: string, deps: LoginDeps): Promise<Response | null> {
  if (req.method === "GET" && pathname === "/auth/login/next") return next(req, deps);
  if (req.method !== "POST") return null;
  const route =
    pathname === "/auth/login/code" ? () => send(req, deps, false)
    : pathname === "/auth/login/code/resend" ? () => send(req, deps, true)
    : pathname === "/auth/login/code/verify" ? () => verify(req, deps)
    : pathname === "/auth/login/second-step" ? () => secondStep(req, deps)
    : null;
  if (route === null) return null;
  return csrfCheck(req) ?? (await route());
}
