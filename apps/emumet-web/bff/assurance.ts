// ============================================================
// Emumet の認証の評価 (Emumet `docs/auth-assurance.md`)。判定は Emumet だけが行い、BFF は結果を使う。
// ============================================================

import { type FetchFn } from "@shuttlepub/auth-bun";
import { upstream } from "./auth-code.ts";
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

function call(deps: AssuranceDeps, path: string, headers: Record<string, string>) {
  return upstream(
    { kratosPublicUrl: "", fetch: deps.fetch, timeoutMs: deps.timeoutMs },
    `${deps.emumetApiUrl.replace(/\/+$/, "")}${path}`,
    { headers: { Accept: "application/json", ...headers } },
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
