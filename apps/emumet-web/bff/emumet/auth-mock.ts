// ============================================================
// Mock モードのメールのコードのログイン: 実モードと同じ経路で、固定の 6 桁を受ける。
// 2 段目の要否・送信と提出の結果は `POST /__mock/auth/scenario` で切り替える (開発・ frontend visual の撮影用)。
// ============================================================

import {
  clearCookieHeader,
  csrfCheck,
  decodeMockCookie,
  encodeMockCookie,
  getCookieValue,
  setCookieHeader,
  type MockSession,
} from "@shuttlepub/auth-bun";
import { normalizeEmail, type SendState } from "../auth-code.ts";
import type { LoginAssurance } from "../assurance.ts";

export const MOCK_CODE = "123456";
/** 第 1 段を通った (2 段目の前の) mock の状態。 */
const FIRST_STEP_COOKIE = "emumet_mock_first_step";

export type AuthScenario = {
  /** `totp` は認証アプリとリカバリーコード、`recovery` はリカバリーコードだけ、`unavailable` は使える手段がない。 */
  readonly secondStep: "none" | "totp" | "recovery" | "unavailable";
  readonly send: "sent" | "wait" | "limited";
  readonly submit: "ok" | "invalid" | "retry";
  readonly recoveryLeft: number;
  /** `send: "limited"` の再送できる時刻。null なら 30 分後。 */
  readonly retryAt: string | null;
};

export const DEFAULT_AUTH_SCENARIO: AuthScenario = { secondStep: "none", send: "sent", submit: "ok", recoveryLeft: 9, retryAt: null };

export function parseAuthScenario(value: unknown): AuthScenario | null {
  if (typeof value !== "object" || value === null) return null;
  const merged = { ...DEFAULT_AUTH_SCENARIO, ...(value as Record<string, unknown>) };
  const valid =
    ["none", "totp", "recovery", "unavailable"].includes(merged.secondStep as string) &&
    ["sent", "wait", "limited"].includes(merged.send as string) &&
    ["ok", "invalid", "retry"].includes(merged.submit as string) &&
    Number.isInteger(merged.recoveryLeft) &&
    (merged.retryAt === null || typeof merged.retryAt === "string");
  return valid ? (merged as AuthScenario) : null;
}

export type AuthMockDeps = {
  readonly setSession: (headers: Headers, session: MockSession) => void;
  readonly mailFrom?: string;
};

export function createAuthMock(deps: AuthMockDeps) {
  let scenario: AuthScenario = DEFAULT_AUTH_SCENARIO;

  const sendState = (): SendState =>
    scenario.send === "wait" ? { state: "wait", after_secs: 42 }
    : scenario.send === "limited" ? { state: "limited", retry_at: scenario.retryAt ?? new Date(Date.now() + 30 * 60_000).toISOString() }
    : { state: "sent" };

  const secondStepAssurance = (): LoginAssurance => ({
    next: scenario.secondStep === "unavailable" ? "unavailable" : "second_step",
    second_step_methods: scenario.secondStep === "totp" ? ["totp", "lookup_secret"] : scenario.secondStep === "recovery" ? ["lookup_secret"] : [],
    recovery_codes_left: scenario.secondStep === "unavailable" ? 0 : scenario.recoveryLeft,
  });

  const signedIn = (username: string, body: unknown): Response => {
    const headers = new Headers({ "Content-Type": "application/json" });
    deps.setSession(headers, { token: `mock-bearer-token-${username}`, username });
    headers.append("Set-Cookie", clearCookieHeader(FIRST_STEP_COOKIE));
    return new Response(JSON.stringify(body), { status: 200, headers });
  };

  const firstStep = (req: Request): MockSession | null => {
    const value = getCookieValue(req, FIRST_STEP_COOKIE);
    return value === null ? null : decodeMockCookie(value);
  };

  const submitFailure = (code: unknown): Response | null => {
    if (scenario.submit === "retry") return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
    if (scenario.submit === "invalid" || code !== MOCK_CODE) return Response.json({ error: "invalid_code" }, { status: 400 });
    return null;
  };

  return {
    reset(next: AuthScenario): void {
      scenario = next;
    },

    async handle(req: Request, pathname: string): Promise<Response | null> {
      if (req.method === "GET" && pathname === "/auth/login/next") {
        if (firstStep(req) === null) return Response.json({ error: "identity_session_missing" }, { status: 401 });
        return Response.json(secondStepAssurance());
      }
      if (req.method === "GET" && pathname === "/auth/oauth/resume") {
        return new Response(null, { status: 302, headers: { Location: "/" } });
      }
      if (req.method !== "POST" || !pathname.startsWith("/auth/login/")) return null;
      if (!["/auth/login/code", "/auth/login/code/resend", "/auth/login/code/verify", "/auth/login/second-step"].includes(pathname)) return null;
      const csrfReject = csrfCheck(req);
      if (csrfReject) return csrfReject;
      const data = ((await req.json().catch(() => null)) ?? {}) as { email?: unknown; code?: unknown };

      if (pathname === "/auth/login/second-step") {
        const first = firstStep(req);
        if (first === null || (scenario.secondStep !== "totp" && scenario.secondStep !== "recovery")) {
          return Response.json({ error: "no_second_step" }, { status: 409 });
        }
        return submitFailure(data.code) ?? signedIn(first.username, { next: "authorize" });
      }

      const email = normalizeEmail(data.email);
      if (email === null) return Response.json({ error: "invalid_request" }, { status: 400 });
      if (pathname !== "/auth/login/code/verify") return Response.json(deps.mailFrom ? { ...sendState(), from: deps.mailFrom } : sendState());

      const failure = submitFailure(data.code);
      if (failure !== null) return failure;
      if (scenario.secondStep === "none") return signedIn(email, { next: "authorize", second_step_methods: [], recovery_codes_left: null });
      const headers = new Headers({ "Content-Type": "application/json" });
      headers.append("Set-Cookie", setCookieHeader(FIRST_STEP_COOKIE, encodeMockCookie({ token: "", username: email })));
      return new Response(JSON.stringify(secondStepAssurance()), { status: 200, headers });
    },
  };
}
