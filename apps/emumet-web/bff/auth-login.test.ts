// ============================================================
// メールのコードのログイン (実モードの BFF)。偽の Kratos・Emumet (認証メールの permit と認証の評価) と固定の時計で確かめる。
// 偽の Kratos は実 Kratos (v1.3.1) をまねる: コードを送れたときも 400 で state=sent_email、誤ったコードも 400。
// ============================================================

import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { createAuthMock } from "./emumet/auth-mock.ts";
import { importCookieKey, sealWithKey, unsealWithKey } from "@shuttlepub/auth-core";
import { AUTH_GEN_COOKIE_NAME } from "./auth-generation.ts";
import { handleLogin, type LoginDeps } from "./auth-login.ts";
import { LOGIN_PROCEDURE_COOKIE, type CookieCodec, type LoginProcedure } from "./auth-proc-cookie.ts";
import { logoutKratos } from "./logout.ts";
import { jsonResponse } from "./test-utils.ts";

const K = "http://kratos.test";
const INTERNAL = "http://internal.test";
const EMUMET = "http://emumet.test";
const EMAIL = "a@example.com";
const NOW = 1_800_000_000_000;

const key = await importCookieKey(btoa("0123456789abcdef0123456789abcdef"));
const codec: CookieCodec = { seal: (data) => sealWithKey(key, data), unseal: (value) => unsealWithKey(key, value) };

type Call = { readonly method: string; readonly url: string; readonly cookie: string; readonly body: any };
type Flow = { readonly id: string; readonly csrf: string; code: string | null };

type Options = {
  /** permit の応答 (null は接続できない)。 */
  permit?: (n: number) => Response | null;
  /** 新しい flow の残り時間 (秒)。 */
  flowTtl?: number;
  /** コードの送信の応答の差し替え (null は接続できない)。 */
  send?: (flow: Flow) => Response | null | undefined;
  inquiry?: () => Response | null;
  submit?: () => Response | null | undefined;
  loginAssurance?: () => Response | null;
  /** 存在しないアドレス (送信は choose_method で失敗する)。 */
  unregistered?: boolean;
};

function fake(options: Options = {}) {
  const calls: Call[] = [];
  const flows = new Map<string, Flow>();
  const sessions = new Set<string>(["old-session"]);
  const warnings: string[] = [];
  let flowCount = 0;
  let permitCount = 0;
  let codeCount = 0;
  let sessionCount = 0;

  const flowBody = (flow: Flow, state: string) => ({
    id: flow.id,
    state,
    expires_at: new Date(NOW + (options.flowTtl ?? 3600) * 1000).toISOString(),
    ui: { nodes: [{ attributes: { name: "csrf_token", value: `token-${flow.id}` } }] },
  });
  const unreachable = (): never => {
    throw new TypeError("unreachable");
  };
  const or = (response: Response | null): Response => response ?? unreachable();

  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const cookie = headers["Cookie"] ?? "";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? "GET", url: url.href, cookie, body });

    if (url.origin === INTERNAL) {
      expect(headers["Authorization"]).toBe("Bearer permit-secret");
      permitCount += 1;
      return or(options.permit ? options.permit(permitCount) : jsonResponse(200, { allowed: true, permit_id: `permit-${permitCount}` }));
    }
    if (url.origin === EMUMET) {
      return or(options.loginAssurance ? options.loginAssurance() : jsonResponse(200, { next: "authorize", second_step_methods: [], recovery_codes_left: null }));
    }
    const sessionValue = cookie.match(/ory_kratos_session=([^;]+)/)?.[1];
    if (url.pathname === "/self-service/login/browser") {
      flowCount += 1;
      const flow: Flow = { id: `flow-${flowCount}`, csrf: `csrf_token_x=csrf-${flowCount}`, code: null };
      flows.set(flow.id, flow);
      return new Response(JSON.stringify(flowBody(flow, "choose_method")), {
        status: 200,
        headers: { "Content-Type": "application/json", "Set-Cookie": `${flow.csrf}; Path=/; HttpOnly` },
      });
    }
    if (url.pathname === "/self-service/login/flows") {
      const flow = flows.get(url.searchParams.get("id")!)!;
      return or(options.inquiry ? options.inquiry() : jsonResponse(200, flowBody(flow, flow.code === null ? "choose_method" : "sent_email")));
    }
    if (url.pathname === "/self-service/login" && init?.method === "POST") {
      const flow = flows.get(url.searchParams.get("flow")!)!;
      expect(cookie).toContain(flow.csrf);
      expect(body.csrf_token).toBe(`token-${flow.id}`);
      if (body.method === "totp" || body.method === "lookup_secret") {
        const answer = body.method === "totp" ? body.totp_code : body.lookup_secret;
        return answer === "654321" ? jsonResponse(200, { session: {} }) : jsonResponse(400, { ui: {} });
      }
      if (body.code === undefined) {
        const override = options.send?.(flow);
        if (override !== undefined) return or(override);
        if (options.unregistered) return jsonResponse(400, flowBody(flow, "choose_method"));
        codeCount += 1;
        flow.code = `code-${codeCount}`;
        return jsonResponse(400, flowBody(flow, "sent_email"));
      }
      const override = options.submit?.();
      if (override !== undefined) return or(override);
      if (body.code !== flow.code) return jsonResponse(400, flowBody(flow, "sent_email"));
      sessionCount += 1;
      const session = `session-${sessionCount}`;
      sessions.add(session);
      const response = jsonResponse(200, { session: {} });
      response.headers.append("Set-Cookie", "csrf_token_x=rotated; Path=/");
      response.headers.append("Set-Cookie", `ory_kratos_session=${session}; Path=/; HttpOnly`);
      return response;
    }
    if (url.pathname === "/self-service/logout/browser") {
      return sessionValue && sessions.has(sessionValue) ? jsonResponse(200, { logout_token: sessionValue }) : jsonResponse(401, {});
    }
    if (url.pathname === "/self-service/logout") {
      sessions.delete(url.searchParams.get("token")!);
      return new Response(null, { status: 303, headers: { "Set-Cookie": "ory_kratos_session=; Path=/; Max-Age=0" } });
    }
    if (url.pathname === "/sessions/whoami") {
      return jsonResponse(sessionValue && sessions.has(sessionValue) ? 200 : 401, {});
    }
    return jsonResponse(404, {});
  };

  const deps: LoginDeps = {
    kratosPublicUrl: K,
    emumetApiUrl: EMUMET,
    permit: { url: INTERNAL, secret: "permit-secret" },
    fetch: fetchFn,
    now: () => NOW,
    codec,
    revokeSession: (req) =>
      logoutKratos(req, { kratosPublicUrl: K, hydra: { publicUrl: "http://hydra.test", clientId: "c", clientSecret: "s" }, fetch: fetchFn, warn: (m) => warnings.push(m) }),
  };
  const kratosCalls = (): Call[] => calls.filter((call) => call.url.startsWith(K));
  return { deps, calls, kratosCalls, flows, sessions, warnings, options };
}

type Fake = ReturnType<typeof fake>;

/** ブラウザの cookie の控え (Set-Cookie を反映する)。 */
function browser(initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial));
  return {
    jar,
    cookie: (): string => [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    apply(response: Response): void {
      for (const header of response.headers.getSetCookie()) {
        const [pair] = header.split(";");
        const at = pair!.indexOf("=");
        const name = pair!.slice(0, at);
        if (/Max-Age=0\b/.test(header)) jar.delete(name);
        else jar.set(name, pair!.slice(at + 1));
      }
    },
  };
}

type Browser = ReturnType<typeof browser>;

async function call(f: Fake, b: Browser, path: string, body?: unknown, cookie = b.cookie()): Promise<{ status: number; body: any; setCookies: string[] }> {
  const request = new Request(`http://localhost:3000${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Origin: "http://localhost:3000", cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = (await handleLogin(request, new URL(request.url).pathname, f.deps))!;
  b.apply(response);
  return { status: response.status, body: await response.json(), setCookies: response.headers.getSetCookie() };
}

const send = (f: Fake, b: Browser, email = EMAIL) => call(f, b, "/auth/login/code", { email });
const resend = (f: Fake, b: Browser, email = EMAIL) => call(f, b, "/auth/login/code/resend", { email });
const verify = (f: Fake, b: Browser, code: string, email = EMAIL) => call(f, b, "/auth/login/code/verify", { email, code });

async function procedureOf(b: Browser): Promise<LoginProcedure & { pad: string }> {
  return (await codec.unseal<LoginProcedure & { pad: string }>(b.jar.get(LOGIN_PROCEDURE_COOKIE)!))!;
}

let warn: Mock<typeof console.warn>;
let log: Mock<typeof console.log>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
  log = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  log.mockRestore();
});

describe("手続きの cookie", () => {
  test("Path=/auth; HttpOnly; SameSite=Lax; Max-Age=3600。長さは成立・未登録・不許可・上限・503 で同じ", async () => {
    const outcomes: Options[] = [
      {},
      { unregistered: true },
      { permit: () => jsonResponse(200, { allowed: false }) },
      { permit: () => jsonResponse(200, { allowed: false, limit: "interval", retry_after_secs: 30 }) },
      { permit: () => jsonResponse(503, null) },
    ];
    const lengths = new Set<number>();
    for (const options of outcomes) {
      const b = browser();
      const { setCookies } = await send(fake(options), b);
      expect(setCookies).toHaveLength(1);
      expect(setCookies[0]).toStartWith(`${LOGIN_PROCEDURE_COOKIE}=`);
      for (const attribute of ["Path=/auth", "HttpOnly", "SameSite=Lax", "Max-Age=3600"]) expect(setCookies[0]).toContain(attribute);
      lengths.add(b.jar.get(LOGIN_PROCEDURE_COOKIE)!.length);
    }
    expect(lengths.size).toBe(1);
  });

  test("中身が変わるのは初回 (gen 0) と成立 (gen+1・新しい flow と csrf) だけ。再送のたびに書き直す", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    const first = await procedureOf(b);
    expect(first).toMatchObject({ v: 1, purpose: "login", gen: 1, flowId: "flow-1", csrfCookie: "csrf_token_x=csrf-1", csrfToken: "token-flow-1", issuedAt: NOW });
    const sealed = b.jar.get(LOGIN_PROCEDURE_COOKIE);

    f.options.permit = () => jsonResponse(200, { allowed: false, limit: "interval", retry_after_secs: 42 });
    expect((await resend(f, b)).body).toEqual({ state: "wait", after_secs: 42 });
    expect(b.jar.get(LOGIN_PROCEDURE_COOKIE)).not.toBe(sealed);
    expect(await procedureOf(b)).toEqual(first);

    f.options.permit = undefined;
    await resend(f, b);
    expect(await procedureOf(b)).toMatchObject({ gen: 2, flowId: "flow-2", csrfToken: "token-flow-2", issuedAt: NOW });

    await send(f, b);
    expect(await procedureOf(b)).toMatchObject({ gen: 1, flowId: "flow-3" });
  });

  test("手続きなし (ない・開けない・同名が複数・別の宛先): 再送は restart で何も呼ばず、提出は Kratos を呼ばず 400", async () => {
    const f = fake();
    const sent = browser();
    await send(f, sent);
    const value = sent.jar.get(LOGIN_PROCEDURE_COOKIE)!;
    const before = f.calls.length;
    const cases = [
      "",
      `${LOGIN_PROCEDURE_COOKIE}=broken`,
      `${LOGIN_PROCEDURE_COOKIE}=${value}; ${LOGIN_PROCEDURE_COOKIE}=${value}`,
    ];
    for (const cookie of cases) {
      expect((await call(f, browser(), "/auth/login/code/resend", { email: EMAIL }, cookie)).body).toEqual({ restart: true });
      expect((await call(f, browser(), "/auth/login/code/verify", { email: EMAIL, code: "code-1" }, cookie)).status).toBe(400);
    }
    expect((await resend(f, sent, "b@example.com")).body).toEqual({ restart: true });
    expect((await verify(f, sent, "code-1", "b@example.com")).status).toBe(400);
    expect(f.calls.length).toBe(before);
  });

  test("手続きなし (用途が違う cookie): 同じ鍵・宛先で正しく封印されていても、再送は restart、提出は 400 で何も呼ばない", async () => {
    const f = fake();
    const sent = browser();
    await send(f, sent);
    const procedure = await procedureOf(sent);
    const sealedWith = async (purpose: string): Promise<string> => `${LOGIN_PROCEDURE_COOKIE}=${await codec.seal({ ...procedure, purpose })}`;
    const before = f.calls.length;
    const other = await sealedWith("registration");
    expect((await call(f, browser(), "/auth/login/code/resend", { email: EMAIL }, other)).body).toEqual({ restart: true });
    expect((await call(f, browser(), "/auth/login/code/verify", { email: EMAIL, code: "code-1" }, other)).status).toBe(400);
    expect(f.calls.length).toBe(before);
    // 対照: 同じ作り方で用途がログインなら通る
    expect((await call(f, browser(), "/auth/login/code/verify", { email: EMAIL, code: "code-1" }, await sealedWith("login"))).status).toBe(200);
  });

  test("Origin が違う POST は 403 で何も呼ばない", async () => {
    const f = fake();
    for (const path of ["/auth/login/code", "/auth/login/code/resend", "/auth/login/code/verify", "/auth/login/second-step"]) {
      const request = new Request(`http://localhost:3000${path}`, { method: "POST", headers: { Origin: "http://evil.example" }, body: "{}" });
      expect((await handleLogin(request, path, f.deps))!.status).toBe(403);
    }
    expect(f.calls).toHaveLength(0);
  });
});

describe("送信と提出の 4 区分", () => {
  test("成立すると前のコードは誤りになり、新しいコードで入れる。成功の後は cookie が消える", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    await resend(f, b);
    expect((await verify(f, b, "code-1")).status).toBe(400);
    expect((await verify(f, b, "code-2")).status).toBe(200);
    expect(b.jar.has(LOGIN_PROCEDURE_COOKIE)).toBe(false);
  });

  test("不許可・失敗・不成立の再送は元の flow のままで、前のコードが通る", async () => {
    for (const change of [
      (o: Options) => (o.permit = () => jsonResponse(200, { allowed: false })),
      (o: Options) => (o.permit = () => null),
      (o: Options) => (o.send = () => jsonResponse(400, { state: "choose_method" })),
      (o: Options) => ((o.send = () => null), (o.inquiry = () => null)),
    ]) {
      const f = fake();
      const b = browser();
      await send(f, b);
      change(f.options);
      expect((await resend(f, b)).body).toEqual({ state: "sent" });
      expect((await verify(f, b, "code-1")).status).toBe(200);
    }
  });

  test("送信の応答の本文を受信中に切れたら、結果不明として 1 回照会する (送れていれば新しいコードで入れる)", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    f.options.send = (flow) => {
      flow.code = "code-cut";
      return new Response(new ReadableStream({ start: (controller) => controller.error(new Error("connection reset")) }), { status: 400 });
    };
    const before = f.calls.length;
    expect((await resend(f, b)).body).toEqual({ state: "sent" });
    expect(f.calls.slice(before).filter((c) => new URL(c.url).pathname === "/self-service/login/flows")).toHaveLength(1);
    expect((await verify(f, b, "code-cut")).status).toBe(200);
  });

  test("gen 0 の提出は Kratos を呼ばず誤り", async () => {
    const f = fake({ permit: () => jsonResponse(200, { allowed: false }) });
    const b = browser();
    await send(f, b);
    expect(await verify(f, b, "code-1")).toMatchObject({ status: 400, body: { error: "invalid_code" } });
    expect(f.kratosCalls()).toHaveLength(0);
  });

  test("Kratos を呼ぶのは許可のときだけで、flow の作成と送信は各 1 回。permit は再試行しない", async () => {
    const f = fake();
    await send(f, browser());
    expect(f.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /auth-mail/permits",
      "GET /self-service/login/browser",
      "POST /self-service/login",
    ]);
    expect(f.calls[0]!.body).toEqual({ purpose: "login", recipient: EMAIL });
    // ログインの flow にはブラウザの session cookie も refresh も付けない
    expect(f.calls[1]!.url).toBe(`${K}/self-service/login/browser`);
    expect(f.calls[1]!.cookie).toBe("");
    expect(f.calls[2]!.body).toEqual({ method: "code", identifier: EMAIL, csrf_token: "token-flow-1", transient_payload: { permit_id: "permit-1" } });

    for (const permit of [() => jsonResponse(503, null), () => null, () => jsonResponse(200, { allowed: false })]) {
      const denied = fake({ permit });
      expect((await send(denied, browser({ ory_kratos_session: "old-session" }))).body).toEqual({ state: "sent" });
      expect(denied.calls.filter((c) => c.url.startsWith(INTERNAL))).toHaveLength(1);
      expect(denied.kratosCalls()).toHaveLength(0);
    }
  });

  test("応答は permit の結果だけで決まる", async () => {
    const hourly = fake({ permit: () => jsonResponse(200, { allowed: false, limit: "hourly", retry_at: "2027-01-01T00:00:00.2Z", retry_after_secs: 600 }) });
    expect((await send(hourly, browser())).body).toEqual({ state: "limited", retry_at: "2027-01-01T00:00:00.2Z" });
    expect((await send(fake({ unregistered: true }), browser())).body).toEqual({ state: "sent" });
  });

  test("送信の結果が分からないときは同じ要求で 1 回だけ照会する: sent_email なら成立、読めなければ不成立", async () => {
    for (const failure of [() => null, () => jsonResponse(500, null)]) {
      const established = fake({ send: (flow) => ((flow.code = "code-1"), failure()) });
      const b = browser();
      await send(established, b);
      expect(established.calls.filter((c) => c.url.includes("/login/flows?"))).toHaveLength(1);
      expect((await procedureOf(b)).gen).toBe(1);

      for (const inquiry of [() => null, () => jsonResponse(410, {}), undefined]) {
        const lost = fake({ send: failure, inquiry });
        const c = browser();
        expect((await send(lost, c)).body).toEqual({ state: "sent" });
        expect(lost.calls.filter((call) => call.url.includes("/login/flows?"))).toHaveLength(1);
        expect((await procedureOf(c)).gen).toBe(0);
      }
    }
  });

  test("flow の残りが 659 秒なら送らず、660・661 秒なら送る", async () => {
    for (const [flowTtl, gen] of [[659, 0], [660, 1], [661, 1]] as const) {
      const f = fake({ flowTtl });
      const b = browser();
      await send(f, b);
      expect((await procedureOf(b)).gen).toBe(gen);
      expect(f.calls.filter((c) => c.method === "POST" && c.url.startsWith(K))).toHaveLength(gen);
    }
  });

  test("提出の時間切れ・5xx は 503 で、cookie は変えない", async () => {
    for (const submit of [() => null, () => jsonResponse(502, null)]) {
      const f = fake();
      const b = browser();
      await send(f, b);
      f.options.submit = submit;
      const result = await verify(f, b, "code-1");
      expect(result).toMatchObject({ status: 503, setCookies: [] });
    }
  });

  test("誤りで Kratos の csrf の cookie が変わったときだけ、csrf の 2 項目を書き直す", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    const before = await procedureOf(b);
    expect((await verify(f, b, "wrong")).setCookies).toEqual([]);
    f.options.submit = () => {
      const response = jsonResponse(400, { ui: { nodes: [{ attributes: { name: "csrf_token", value: "token-new" } }] } });
      response.headers.append("Set-Cookie", "csrf_token_x=csrf-new; Path=/");
      return response;
    };
    const result = await verify(f, b, "wrong");
    expect(result.status).toBe(400);
    expect(result.setCookies).toHaveLength(1);
    expect(await procedureOf(b)).toEqual({ ...before, csrfCookie: "csrf_token_x=csrf-new", csrfToken: "token-new", pad: expect.any(String) });
  });
});

describe("提出の成功", () => {
  async function loggedIn(cookies: Record<string, string>, options: Options = {}) {
    const f = fake(options);
    const b = browser(cookies);
    await send(f, b);
    const result = await verify(f, b, "code-1");
    return { f, b, result };
  }

  test("新しい session cookie と世代を出し、手続きの cookie を消す。csrf の cookie は渡さない", async () => {
    const { result } = await loggedIn({});
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ next: "authorize", second_step_methods: [], recovery_codes_left: null });
    expect(result.setCookies.map((c) => c.split("=")[0])).toEqual([LOGIN_PROCEDURE_COOKIE, "ory_kratos_session", AUTH_GEN_COOKIE_NAME]);
    expect(result.setCookies[0]).toContain("Max-Age=0");
    expect(result.setCookies[1]).toStartWith("ory_kratos_session=session-1;");
  });

  test("前の Kratos session を失効させ、その Set-Cookie は付けない", async () => {
    const { f, result } = await loggedIn({ ory_kratos_session: "old-session" });
    expect(f.sessions.has("old-session")).toBe(false);
    expect(f.sessions.has("session-1")).toBe(true);
    expect(result.setCookies.filter((c) => c.startsWith("ory_kratos_session="))).toEqual(["ory_kratos_session=session-1; Path=/; HttpOnly"]);
  });

  test("失効に失敗しても応答は同じ。cookie がない・複数なら Kratos の logout を呼ばない", async () => {
    const f = fake();
    const b = browser({ ory_kratos_session: "old-session" });
    await send(f, b);
    const original = f.deps.revokeSession;
    const failing: LoginDeps = {
      ...f.deps,
      revokeSession: (req) => logoutKratos(req, { kratosPublicUrl: "http://down.test", hydra: { publicUrl: "", clientId: "", clientSecret: "" }, fetch: async () => { throw new TypeError("down"); }, warn: (m) => f.warnings.push(m) }),
    };
    const result = await call({ ...f, deps: failing }, b, "/auth/login/code/verify", { email: EMAIL, code: "code-1" });
    expect(result.status).toBe(200);
    expect(result.setCookies.map((c) => c.split("=")[0])).toEqual([LOGIN_PROCEDURE_COOKIE, "ory_kratos_session", AUTH_GEN_COOKIE_NAME]);
    expect(f.warnings).toEqual(["kratos logout failed: stage=flow"]);
    expect(original).toBeDefined();

    for (const cookie of ["", "ory_kratos_session=old-session; ory_kratos_session=other"]) {
      const g = fake();
      const c = browser();
      await send(g, c);
      await call(g, c, "/auth/login/code/verify", { email: EMAIL, code: "code-1" }, [c.cookie(), cookie].filter(Boolean).join("; "));
      expect(g.kratosCalls().filter((call) => call.url.includes("/logout"))).toHaveLength(0);
    }
  });

  test("login-assurance は新しい session で呼び、そのまま返す。503・時間切れなら authorize", async () => {
    const assurance = { next: "second_step", second_step_methods: ["lookup_secret"], recovery_codes_left: 3 };
    const { f, result } = await loggedIn({}, { loginAssurance: () => jsonResponse(200, assurance) });
    expect(result.body).toEqual(assurance);
    expect(f.calls.find((c) => c.url === `${EMUMET}/auth/login-assurance`)!.cookie).toBe("ory_kratos_session=session-1");
    for (const loginAssurance of [() => jsonResponse(503, {}), () => null]) {
      expect((await loggedIn({}, { loginAssurance })).result.body).toEqual({ next: "authorize" });
    }
  });
});

describe("2 段目", () => {
  const pending = { next: "second_step", second_step_methods: ["totp", "lookup_secret"], recovery_codes_left: 4 };
  const second = (f: Fake, b: Browser, method: string, code: string) => call(f, b, "/auth/login/second-step", { method, code });
  const signedIn = () => browser({ ory_kratos_session: "old-session", [AUTH_GEN_COOKIE_NAME]: "gen-1" });

  test("同じ session に aal=aal2 の flow を作って提出する。世代は発行せず、resume の cookie がなければ authorize", async () => {
    const f = fake({ loginAssurance: () => jsonResponse(200, pending) });
    f.deps = { ...f.deps, readOAuthCookie: async () => null } as LoginDeps;
    const result = await second(f, signedIn(), "totp", "654321");
    expect(result).toMatchObject({ status: 200, body: { next: "authorize" }, setCookies: [] });
    const [create, submit] = f.kratosCalls();
    expect(create!.url).toBe(`${K}/self-service/login/browser?aal=aal2`);
    expect(create!.cookie).toBe("ory_kratos_session=old-session");
    expect(submit!.body).toEqual({ method: "totp", totp_code: "654321", csrf_token: "token-flow-1" });
    expect(submit!.cookie).toBe("ory_kratos_session=old-session; csrf_token_x=csrf-1");
  });

  test("今の世代で期限内の resume の cookie があれば resume。別の世代・期限切れは authorize", async () => {
    const resume = { resume: true, returnTo: "/accounts/new", gen: "gen-1", expiresAt: NOW / 1000 + 60 };
    for (const [cookie, next] of [
      [resume, "resume"],
      [{ ...resume, gen: "gen-0" }, "authorize"],
      [{ ...resume, expiresAt: NOW / 1000 - 1 }, "authorize"],
    ] as const) {
      const f = fake({ loginAssurance: () => jsonResponse(200, pending) });
      const b = signedIn();
      b.jar.set("ratcap_oauth", await codec.seal(cookie));
      expect((await second(f, b, "lookup_secret", "654321")).body).toEqual({ next });
    }
  });

  test("誤りは 400。前提が偽 (session なし・second_step でない・手段がない) は Kratos を呼ばず 409、評価の 503 は 503", async () => {
    const wrong = fake({ loginAssurance: () => jsonResponse(200, pending) });
    expect((await second(wrong, signedIn(), "totp", "000000")).status).toBe(400);

    const cases: [Options["loginAssurance"], Browser, number][] = [
      [undefined, browser(), 409],
      [() => jsonResponse(401, {}), signedIn(), 409],
      [() => jsonResponse(200, { ...pending, next: "restart" }), signedIn(), 409],
      [() => jsonResponse(200, { ...pending, second_step_methods: ["lookup_secret"] }), signedIn(), 409],
      [() => jsonResponse(503, {}), signedIn(), 503],
      [() => null, signedIn(), 503],
    ];
    for (const [loginAssurance, b, status] of cases) {
      const f = fake({ loginAssurance });
      expect((await second(f, b, "totp", "654321")).status).toBe(status);
      expect(f.kratosCalls()).toHaveLength(0);
    }
  });

  test("GET /auth/login/next は login-assurance をそのまま返す (401・503)", async () => {
    const f = fake({ loginAssurance: () => jsonResponse(200, pending) });
    expect(await call(f, signedIn(), "/auth/login/next")).toMatchObject({ status: 200, body: pending });
    expect((await call(f, browser(), "/auth/login/next")).status).toBe(401);
    f.options.loginAssurance = () => jsonResponse(401, {});
    expect((await call(f, signedIn(), "/auth/login/next")).status).toBe(401);
    f.options.loginAssurance = () => null;
    expect((await call(f, signedIn(), "/auth/login/next")).status).toBe(503);
  });

  test("password のログインの経路はない", async () => {
    const f = fake();
    const request = new Request("http://localhost:3000/auth/login", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: "{}" });
    expect(await handleLogin(request, "/auth/login", f.deps)).toBeNull();
  });
});

describe("認証メールの差出人", () => {
  const FROM = "Emumet <no-reply@emumet.example>";

  test("設定があるときだけ、送信と再送の応答に from を入れる", async () => {
    const f = fake();
    const b = browser();
    const configured: Fake = { ...f, deps: { ...f.deps, mailFrom: FROM } };
    expect((await send(configured, b)).body).toEqual({ state: "sent", from: FROM });
    expect((await resend(configured, b)).body).toEqual({ state: "sent", from: FROM });
  });

  test("未設定なら項目を出さない", async () => {
    const f = fake();
    const b = browser();
    expect((await send(f, b)).body).toStrictEqual({ state: "sent" });
    expect((await resend(f, b)).body).toStrictEqual({ state: "sent" });
  });

  test("mock モードも同じ", async () => {
    const request = (): Request =>
      new Request("http://localhost:3000/auth/login/code", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: JSON.stringify({ email: EMAIL }) });
    const body = async (mailFrom?: string): Promise<unknown> =>
      (await createAuthMock({ setSession: () => {}, mailFrom }).handle(request(), "/auth/login/code"))!.json();
    expect(await body(FROM)).toEqual({ state: "sent", from: FROM });
    expect(await body()).toStrictEqual({ state: "sent" });
  });
});

describe("ログ", () => {
  test("送信・提出・失敗のどれでも、宛先・コード・csrf・session を出さない", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const permit of [undefined, () => jsonResponse(503, { detail: "upstream body" })]) {
        const f = fake({ permit });
        const b = browser({ ory_kratos_session: "old-session" });
        await send(f, b);
        await verify(f, b, "code-1");
      }
      const logged = [...warn.mock.calls, ...log.mock.calls, ...error.mock.calls].flat().join("\n");
      for (const secret of [EMAIL, "code-1", "csrf-1", "old-session", "session-1", "upstream body", "permit-secret", "permit-1"]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      error.mockRestore();
    }
  });
});
