// ============================================================
// Mock モードのログインと新規登録: 実モードと同じ経路で、固定の 6 桁を受ける。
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
import { DEFAULT_AUTH_SCENARIO, parseAuthScenario, type AuthScenario } from "./auth-scenarios.ts";

export const MOCK_CODE = "123456";
/** 第 1 段を通った (2 段目の前の) mock の状態。 */
const FIRST_STEP_COOKIE = "emumet_mock_first_step";
const REGISTRATION_THEN_COOKIE = "emumet_mock_registration_then";
const REGISTRATION_ROUTES = ["/auth/registration/code", "/auth/registration/code/resend", "/auth/registration/code/verify"];
const PASSKEY_ROUTES = ["/auth/login/passkey/options", "/auth/login/passkey", "/auth/passkey/options", "/auth/passkey"];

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

  /** 新規登録。行き先の選択は cookie に持つ (実モードは手続きの cookie)。登録済みは画面と送信を変えず、提出だけが誤りになる。 */
  const registration = async (req: Request, pathname: string): Promise<Response> => {
    const data = ((await req.json().catch(() => null)) ?? {}) as { email?: unknown; code?: unknown; then?: unknown };
    const email = normalizeEmail(data.email);
    if (email === null) return Response.json({ error: "invalid_request" }, { status: 400 });

    if (pathname === "/auth/registration/code/verify") {
      const failure = submitFailure(data.code);
      if (failure !== null) return failure;
      if (scenario.registered) return Response.json({ error: "invalid_code" }, { status: 400 });
      return signedIn(email, { next: "oauth", then: getCookieValue(req, REGISTRATION_THEN_COOKIE) === "passkey" ? "passkey" : "done" });
    }

    if (pathname === "/auth/registration/code/resend" && getCookieValue(req, REGISTRATION_THEN_COOKIE) === null) {
      return Response.json({ restart: true });
    }
    const response = Response.json(deps.mailFrom ? { ...sendState(), from: deps.mailFrom } : sendState());
    if (pathname === "/auth/registration/code") {
      response.headers.append("Set-Cookie", setCookieHeader(REGISTRATION_THEN_COOKIE, data.then === "passkey" ? "passkey" : "done"));
    }
    return response;
  };

  /** passkey のログインと追加。options はブラウザの画面が開く最小の形で、応答は検査しない。 */
  const passkey = async (req: Request, pathname: string): Promise<Response> => {
    if (scenario.submit === "retry") return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
    if (pathname === "/auth/login/passkey/options") {
      return Response.json({ options: JSON.stringify({ publicKey: { challenge: "bW9jay1jaGFsbGVuZ2U", userVerification: "preferred" } }) });
    }
    if (pathname === "/auth/login/passkey") return signedIn("passkey@mock.example", { next: "authorize" });
    if (pathname === "/auth/passkey/options") {
      const publicKey = {
        challenge: "bW9jay1jaGFsbGVuZ2U",
        rp: { name: "Emumet" },
        user: { id: "bW9jay11c2Vy", name: "passkey@mock.example", displayName: "passkey@mock.example" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        // メールを入力しないログインで見つけられる passkey にする
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      };
      return Response.json({ options: JSON.stringify({ credentialOptions: { publicKey } }) });
    }
    return Response.json({});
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
      // C-55 の帯が読む値だけを scenario から返す
      if (req.method === "GET" && pathname === "/auth/assurance") {
        return Response.json({ admin_entry: null, verified_until: null, reauth_methods: [], second_step_methods: [], second_step_pending: false, recovery_codes_left: scenario.recoveryLeft });
      }
      if (req.method !== "POST") return null;
      if (REGISTRATION_ROUTES.includes(pathname)) return csrfCheck(req) ?? registration(req, pathname);
      if (PASSKEY_ROUTES.includes(pathname)) return csrfCheck(req) ?? passkey(req, pathname);
      if (!pathname.startsWith("/auth/login/")) return null;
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
