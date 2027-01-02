// ============================================================
// Mock モードの新規登録と passkey の経路 (実モードと同じ経路と応答の形)。scenario の切り替えも確かめる。
// ============================================================

import { describe, expect, test } from "bun:test";
import { createAuthMock, MOCK_CODE } from "./auth-mock.ts";
import { DEFAULT_AUTH_SCENARIO } from "./auth-scenarios.ts";

const ORIGIN = "http://localhost:3000";
const EMAIL = "new@example.com";

function mock() {
  const sessions: string[] = [];
  const auth = createAuthMock({ setSession: (_headers, session) => void sessions.push(session.username) });
  const post = async (path: string, body: unknown, cookie = "", origin = ORIGIN) => {
    const request = new Request(`${ORIGIN}${path}`, { method: "POST", headers: { Origin: origin, Cookie: cookie }, body: JSON.stringify(body) });
    const response = (await auth.handle(request, path))!;
    const setCookie = response.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    return { status: response.status, body: (await response.json()) as any, cookie: setCookie };
  };
  return { auth, post, sessions };
}

describe("mock の新規登録", () => {
  test("送信の後の提出で、選んだ行き先を返して session を作る", async () => {
    for (const then of ["passkey", "done"]) {
      const m = mock();
      const sent = await m.post("/auth/registration/code", { email: EMAIL, then });
      expect([sent.status, sent.body]).toEqual([200, { state: "sent" }]);
      const done = await m.post("/auth/registration/code/verify", { email: EMAIL, code: MOCK_CODE }, sent.cookie);
      expect([done.status, done.body]).toEqual([200, { next: "oauth", then }]);
      expect(m.sessions).toEqual([EMAIL]);
    }
  });

  test("手続きのない再送は restart", async () => {
    expect((await mock().post("/auth/registration/code/resend", { email: EMAIL })).body).toEqual({ restart: true });
  });

  test("登録済みは送信の応答が同じで、提出だけが誤りになる", async () => {
    const m = mock();
    m.auth.reset({ ...DEFAULT_AUTH_SCENARIO, registered: true });
    const sent = await m.post("/auth/registration/code", { email: EMAIL, then: "done" });
    expect(sent.body).toEqual({ state: "sent" });
    const refused = await m.post("/auth/registration/code/verify", { email: EMAIL, code: MOCK_CODE }, sent.cookie);
    expect([refused.status, refused.body]).toEqual([400, { error: "invalid_code" }]);
    expect(m.sessions).toEqual([]);
  });

  test("origin が違えば 403", async () => {
    expect((await mock().post("/auth/registration/code", { email: EMAIL, then: "done" }, "", "http://evil.example")).status).toBe(403);
  });
});

describe("mock の passkey", () => {
  test("ログインと追加は options を返し、提出が通る", async () => {
    const m = mock();
    const login = await m.post("/auth/login/passkey/options", {});
    expect(JSON.parse(login.body.options).publicKey.challenge).toBeString();
    expect((await m.post("/auth/login/passkey", { credential: "{}" })).body).toEqual({ next: "authorize" });
    expect(m.sessions).toHaveLength(1);
    const settings = await m.post("/auth/passkey/options", {});
    expect(JSON.parse(settings.body.options).credentialOptions.publicKey.authenticatorSelection).toEqual({ residentKey: "required", userVerification: "required" });
    expect((await m.post("/auth/passkey", { credential: "{}", name: "x" })).status).toBe(200);
  });

  test("提出の結果が retry の scenario は 503", async () => {
    const m = mock();
    m.auth.reset({ ...DEFAULT_AUTH_SCENARIO, submit: "retry" });
    expect((await m.post("/auth/login/passkey/options", {})).status).toBe(503);
    expect((await m.post("/auth/registration/code/verify", { email: EMAIL, code: MOCK_CODE })).status).toBe(503);
  });

  test("C-55 の帯が読む残りの数は scenario の値", async () => {
    const m = mock();
    m.auth.reset({ ...DEFAULT_AUTH_SCENARIO, recoveryLeft: 2 });
    const response = (await m.auth.handle(new Request(`${ORIGIN}/auth/assurance`), "/auth/assurance"))!;
    expect(((await response.json()) as { recovery_codes_left: number }).recovery_codes_left).toBe(2);
  });
});
