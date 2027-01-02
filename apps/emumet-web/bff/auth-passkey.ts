// ============================================================
// passkey のログインと、設定の追加 (実モード)。Kratos の browser flow を BFF が代理する。
// options: flow を作り、csrf・flow id・期限を暗号化 cookie に封印して options だけを返す。
// 提出: BFF が UP と UV を確かめてから Kratos へ出し、出した後は結果にかかわらず cookie を消す。
// 追加は、Emumet の事前の確認 (options の前) と名前の保存 (提出の前) の両方が通ったときだけ進める
// (Emumet `docs/auth-settings.md`)。削除 (`passkey_remove`) は送らない。
// ============================================================

import { csrfCheck, kratosSessionCookie } from "@shuttlepub/auth-bun";
import { newGenerationCookie } from "./auth-generation.ts";
import { flowOf, kratosSetCookies, kratosUrl, sessionCookieOf, upstream, type KratosDeps } from "./auth-code.ts";
import { badRequest, jsonBody, respond, unavailable } from "./auth-http.ts";
import {
  clearProcedureCookie,
  cookieCodec,
  procedureCookie,
  readPasskeyProcedure,
  type CookieCodec,
  type PasskeyProcedure,
  type PasskeyPurpose,
} from "./auth-proc-cookie.ts";
import { authorizePasskeyAdd, type AssuranceDeps } from "./assurance.ts";
import { readPasskeyResponse } from "./webauthn-uv.ts";
import type { AppAccess } from "./app-access.ts";

/** settings の提出は Emumet の hook (期限 5 秒) を待つので、それより長くする。 */
const SETTINGS_SUBMIT_TIMEOUT_MS = 10_000;

export type PasskeyDeps = KratosDeps &
  AssuranceDeps & {
    /** ログインの前の Kratos session を失効させる (ベストエフォート)。 */
    readonly revokeSession: (req: Request) => Promise<unknown>;
    /** app session の access token。なければ null。 */
    readonly appAccess: (req: Request) => Promise<AppAccess | null>;
    readonly codec?: CookieCodec;
    readonly now?: () => number;
  };

const uvRequired = (setCookies: readonly string[] = []): Response => respond(400, { error: "uv_required" }, setCookies);
const noProcedure = (setCookies: readonly string[] = []): Response => respond(409, { error: "no_procedure" }, setCookies);

const now = (deps: PasskeyDeps): number => (deps.now ?? Date.now)();

function nodeValue(body: unknown, name: string): string | null {
  const nodes = (body as { ui?: { nodes?: { attributes?: { name?: unknown; value?: unknown } }[] } } | null)?.ui?.nodes;
  const value = nodes?.find((node) => node.attributes?.name === name)?.attributes?.value;
  return typeof value === "string" && value !== "" ? value : null;
}

async function sealedFlow(deps: PasskeyDeps, purpose: PasskeyPurpose, flow: { id: string; expiresAt: string; csrfCookie: string; csrfToken: string }): Promise<string> {
  const procedure: PasskeyProcedure = { v: 1, purpose, flowId: flow.id, flowExpiresAt: flow.expiresAt, csrfCookie: flow.csrfCookie, csrfToken: flow.csrfToken, issuedAt: now(deps) };
  return procedureCookie(procedure, deps.codec ?? cookieCodec);
}

// ---------------------------------------------------------------- ログイン

// session cookie も refresh も付けない (新しい session を作る)
async function loginOptions(deps: PasskeyDeps): Promise<Response> {
  const result = await upstream(deps, kratosUrl(deps, "/self-service/login/browser"), { headers: { Accept: "application/json" } });
  const flow = flowOf(result);
  const options = nodeValue(result?.body, "passkey_challenge");
  if (flow === null || options === null) return unavailable();
  return respond(200, { options }, [await sealedFlow(deps, "pk_login", flow)]);
}

async function login(req: Request, deps: PasskeyDeps): Promise<Response> {
  const credential = (await jsonBody(req))?.credential;
  const response = readPasskeyResponse("assertion", credential);
  if (response === null) return badRequest();
  const procedure = await readPasskeyProcedure(req, "pk_login", now(deps), deps.codec);
  if (procedure === null) return noProcedure();
  if (!response.verified) return uvRequired();

  const result = await upstream(deps, kratosUrl(deps, `/self-service/login?flow=${encodeURIComponent(procedure.flowId)}`), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: procedure.csrfCookie },
    body: JSON.stringify({ method: "passkey", passkey_login: credential, csrf_token: procedure.csrfToken }),
  });
  const clear = [clearProcedureCookie("pk_login")];
  if (result === null || result.response.status >= 500) return unavailable(clear);
  if (!result.response.ok) return respond(400, { error: "invalid_passkey" }, clear);
  if (sessionCookieOf(result.response) === null) return unavailable(clear);

  await deps.revokeSession(req);
  return respond(200, { next: "authorize" }, [...clear, ...kratosSetCookies(result.response), newGenerationCookie()]);
}

// ---------------------------------------------------------------- 設定の追加

type Caller = { readonly access: AppAccess; readonly session: string };

/** app session と Kratos session の両方がある呼び出し者。欠ければ応答を返す。 */
async function settingsCaller(req: Request, deps: PasskeyDeps): Promise<Caller | Response> {
  const access = await deps.appAccess(req);
  if (access === null) return respond(401, { error: "unauthenticated" });
  const session = kratosSessionCookie(req);
  return session === null ? respond(403, { error: "identity_session_missing" }, access.setCookies) : { access, session };
}

async function settingsOptions(req: Request, deps: PasskeyDeps): Promise<Response> {
  const caller = await settingsCaller(req, deps);
  if (caller instanceof Response) return caller;
  const { access, session } = caller;

  const refused = await authorizePasskeyAdd(deps, access.accessToken, session);
  if (refused !== null) return respond(refused.status, { error: refused.error }, access.setCookies);

  const result = await upstream(deps, kratosUrl(deps, "/self-service/settings/browser"), { headers: { Accept: "application/json", Cookie: session } });
  const status = result?.response.status;
  if (status !== undefined && status >= 400 && status < 500) return respond(status, { error: "settings_refused" }, access.setCookies);
  const flow = flowOf(result);
  const options = nodeValue(result?.body, "passkey_create_data");
  if (flow === null || options === null) return unavailable(access.setCookies);
  return respond(200, { options }, [...access.setCookies, await sealedFlow(deps, "pk_settings", flow)]);
}

async function settingsRegister(req: Request, deps: PasskeyDeps): Promise<Response> {
  const data = await jsonBody(req);
  const credential = data?.credential;
  const name = data?.name;
  const response = readPasskeyResponse("attestation", credential);
  if (response === null || typeof name !== "string") return badRequest();
  const procedure = await readPasskeyProcedure(req, "pk_settings", now(deps), deps.codec);
  if (procedure === null) return noProcedure();
  if (!response.verified) return uvRequired();
  const caller = await settingsCaller(req, deps);
  if (caller instanceof Response) return caller;
  const { access, session } = caller;
  const done = [...access.setCookies, clearProcedureCookie("pk_settings")];

  const refused = await authorizePasskeyAdd(deps, access.accessToken, session, { credential_id: response.rawId, name });
  if (refused !== null) return respond(refused.status, { error: refused.error }, done);

  const result = await upstream({ ...deps, timeoutMs: deps.timeoutMs ?? SETTINGS_SUBMIT_TIMEOUT_MS }, kratosUrl(deps, `/self-service/settings?flow=${encodeURIComponent(procedure.flowId)}`), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: `${session}; ${procedure.csrfCookie}` },
    body: JSON.stringify({ method: "passkey", passkey_settings_register: credential, csrf_token: procedure.csrfToken }),
  });
  if (result === null || result.response.status >= 500) return unavailable(done);
  if (result.response.status >= 400) return respond(result.response.status, { error: "settings_refused" }, done);
  if (!result.response.ok) return unavailable(done);
  return respond(200, {}, [...done, ...kratosSetCookies(result.response)]);
}

export async function handlePasskey(req: Request, pathname: string, deps: PasskeyDeps): Promise<Response | null> {
  if (req.method !== "POST") return null;
  const route =
    pathname === "/auth/login/passkey/options" ? () => loginOptions(deps)
    : pathname === "/auth/login/passkey" ? () => login(req, deps)
    : pathname === "/auth/passkey/options" ? () => settingsOptions(req, deps)
    : pathname === "/auth/passkey" ? () => settingsRegister(req, deps)
    : null;
  if (route === null) return null;
  return csrfCheck(req) ?? (await route());
}
