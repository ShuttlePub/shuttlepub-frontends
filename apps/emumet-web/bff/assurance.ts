// ============================================================
// Emumet の認証の評価 (Emumet `docs/auth-assurance.md`)。判定は Emumet だけが行い、BFF は結果を使う。
// ============================================================

import { kratosSessionCookie, type FetchFn } from "@shuttlepub/auth-bun";
import { upstream } from "./auth-code.ts";
import { respond, unavailable } from "./auth-http.ts";
import type { AppAccess } from "./app-access.ts";
import type { components } from "./emumet/generated/emumet-api.ts";

type Schemas = components["schemas"];

export type AssuranceDeps = {
  readonly emumetApiUrl: string;
  readonly fetch?: FetchFn;
  readonly timeoutMs?: number;
};

export type SecondStepMethod = "totp" | "lookup_secret";

/** `GET /auth/login-assurance` の 200。 */
export type LoginAssurance = {
  readonly next: "authorize" | "second_step" | "unavailable" | "restart";
  readonly second_step_methods: readonly SecondStepMethod[];
  readonly recovery_codes_left: number | null;
};

export type LoginAssuranceResult =
  | { readonly status: 200; readonly body: LoginAssurance }
  | { readonly status: 401 | 503 };

function call(deps: AssuranceDeps, path: string, headers: Record<string, string>, body?: unknown) {
  return upstream(
    { kratosPublicUrl: "", fetch: deps.fetch, timeoutMs: deps.timeoutMs },
    `${deps.emumetApiUrl.replace(/\/+$/, "")}${path}`,
    body === undefined
      ? { headers: { Accept: "application/json", ...headers } }
      : { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) },
  );
}

/** ログインの途中の評価。`cookie` は `ory_kratos_session=値`。401 と 200 以外は 503 とする。 */
export async function loginAssurance(deps: AssuranceDeps, cookie: string): Promise<LoginAssuranceResult> {
  const result = await call(deps, "/auth/login-assurance", { Cookie: cookie });
  if (result?.response.status === 401) return { status: 401 };
  const body = result?.body as Partial<Schemas["LoginAssuranceResponse"]> | null | undefined;
  if (result?.response.status !== 200 || typeof body?.next !== "string" || !Array.isArray(body.second_step_methods)) return { status: 503 };
  // The schema says `string`; the values are the ones Emumet documents.
  const next = body.next as LoginAssurance["next"];
  const methods = body.second_step_methods as LoginAssurance["second_step_methods"];
  return { status: 200, body: { next, second_step_methods: methods, recovery_codes_left: body.recovery_codes_left ?? null } };
}

export type IdentityAssuranceResult =
  | { readonly ok: true; readonly kratosSessionId: string }
  | { readonly ok: false; readonly reason: "subject_mismatch" | "assurance_unavailable"; readonly status: number | null };

/** `GET /api/v1/auth/assurance`: Emumet が token の主体と Kratos の identity を照合する。 */
export async function identityAssurance(deps: AssuranceDeps, accessToken: string, cookie: string | null): Promise<IdentityAssuranceResult> {
  const result = await call(deps, "/api/v1/auth/assurance", { Authorization: `Bearer ${accessToken}`, ...(cookie === null ? {} : { Cookie: cookie }) });
  const status = result?.response.status ?? null;
  if (status === 403) return { ok: false, reason: "subject_mismatch", status };
  const sessionId = (result?.body as Partial<Schemas["AssuranceResponse"]> | null | undefined)?.kratos_session_id;
  if (status !== 200 || typeof sessionId !== "string") return { ok: false, reason: "assurance_unavailable", status };
  return { ok: true, kratosSessionId: sessionId };
}

/** 設定の passkey の追加を断る応答 (status は SPA へそのまま返す)。 */
export type PasskeyRefusal = { readonly status: 400 | 401 | 403 | 409 | 503; readonly error: string };

/**
 * `POST /api/v1/auth/settings/authorize`。`passkey` なしは options の前の確認、ありは提出の前の確認と名前の保存。
 * 通れば null。
 */
export async function authorizePasskeyAdd(
  deps: AssuranceDeps,
  accessToken: string,
  cookie: string,
  passkey?: Schemas["ProposedPasskeyRequest"],
): Promise<PasskeyRefusal | null> {
  const request: Schemas["AuthSettingsAuthorizeRequest"] = { op: "passkey_add", ...(passkey === undefined ? {} : { passkey }) };
  const result = await call(deps, "/api/v1/auth/settings/authorize", { Authorization: `Bearer ${accessToken}`, Cookie: cookie }, request);
  const status = result?.response.status;
  if (status === 200) return null;
  const code = (result?.body as { code?: unknown } | null | undefined)?.code;
  const error = typeof code === "string" ? code : "temporarily_unavailable";
  if (status === 401 || status === 403 || status === 409) return { status, error };
  if (status === 422) return { status: 400, error };
  return { status: 503, error: "temporarily_unavailable" };
}

export type AssuranceRouteDeps = AssuranceDeps & { readonly appAccess: (req: Request) => Promise<AppAccess | null> };

/** `GET /auth/assurance`: 画面が使う値だけを返す (判定は Emumet)。 */
export async function handleAssurance(req: Request, pathname: string, deps: AssuranceRouteDeps): Promise<Response | null> {
  if (req.method !== "GET" || pathname !== "/auth/assurance") return null;
  const access = await deps.appAccess(req);
  if (access === null) return respond(401, { error: "unauthenticated" });
  const cookie = kratosSessionCookie(req);
  const result = await call(deps, "/api/v1/auth/assurance", { Authorization: `Bearer ${access.accessToken}`, ...(cookie === null ? {} : { Cookie: cookie }) });
  if (result?.response.status === 403) return respond(403, { error: "forbidden" }, access.setCookies);
  const body = result?.body as Partial<Schemas["AssuranceResponse"]> | null | undefined;
  if (result?.response.status !== 200 || !Array.isArray(body?.reauth_methods) || !Array.isArray(body.second_step_methods)) return unavailable(access.setCookies);
  return respond(
    200,
    {
      admin_entry: body.admin_entry ?? null,
      verified_until: body.verified_until ?? null,
      reauth_methods: body.reauth_methods,
      second_step_methods: body.second_step_methods,
      second_step_pending: body.second_step_pending === true,
      recovery_codes_left: body.recovery_codes_left ?? null,
    },
    access.setCookies,
  );
}
