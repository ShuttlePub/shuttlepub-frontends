// ============================================================
// メールのコードの新規登録 (実モードの BFF)。偽の Kratos・Emumet (内部 listener) と固定の時計で確かめる:
// 送信元の判定、permit、登録済みの分岐 (RD-2)、提出、bot_token の受け渡し。
// ============================================================

import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { importCookieKey, sealWithKey, unsealWithKey } from "@shuttlepub/auth-core";
import { AUTH_GEN_COOKIE_NAME } from "./auth-generation.ts";
import { handleRegistration, type RegistrationDeps } from "./auth-registration.ts";
import { REGISTRATION_PROCEDURE_COOKIE, type CookieCodec, type RegistrationProcedure } from "./auth-proc-cookie.ts";
import { jsonResponse } from "./test-utils.ts";

const K = "http://kratos.test";
const INTERNAL = "http://internal.test";
const EMAIL = "new@example.com";
const NOW = 1_800_000_000_000;

const key = await importCookieKey(btoa("0123456789abcdef0123456789abcdef"));
const codec: CookieCodec = { seal: (data) => sealWithKey(key, data), unseal: (value) => unsealWithKey(key, value) };

type Call = { readonly method: string; readonly url: string; readonly cookie: string; readonly body: any };

type Options = {
  sources?: () => Response | null;
  permit?: () => Response | null;
  notices?: () => Response | null;
  submit?: () => Response | null;
};

function fake(options: Options = {}) {
  const calls: Call[] = [];
  const revoked: string[] = [];
  const codes = new Map<string, string>();
  let flows = 0;

  const unreachable = (): never => {
    throw new TypeError("unreachable");
  };
  const or = (response: Response | null): Response => response ?? unreachable();
  const flowBody = (id: string, state: string) => ({
    id,
    state,
    expires_at: new Date(NOW + 3600_000).toISOString(),
    ui: { nodes: [{ attributes: { name: "csrf_token", value: `token-${id}` } }] },
  });

  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? "GET", url: url.href, cookie: headers["Cookie"] ?? "", body });

    if (url.origin === INTERNAL) {
      expect(headers["Authorization"]).toBe("Bearer permit-secret");
      if (url.pathname === "/auth-mail/registration-sources") return or(options.sources ? options.sources() : jsonResponse(200, { allowed: true }));
      if (url.pathname === "/auth-mail/permits") return or(options.permit ? options.permit() : jsonResponse(200, { allowed: true, permit_id: "permit-1" }));
      if (url.pathname === "/auth-mail/registration-notices") return or(options.notices ? options.notices() : jsonResponse(200, { notified: false }));
    }
    if (url.pathname === "/self-service/registration/browser") {
      flows += 1;
      const response = jsonResponse(200, flowBody(`flow-${flows}`, "choose_method"));
      response.headers.append("Set-Cookie", `csrf_token_x=csrf-${flows}; Path=/; HttpOnly`);
      return response;
    }
    if (url.pathname === "/self-service/registration" && init?.method === "POST") {
      const id = url.searchParams.get("flow")!;
      if (body.code === undefined) {
        codes.set(id, "123456");
        return jsonResponse(400, flowBody(id, "sent_email"));
      }
      if (options.submit) return or(options.submit());
      if (body.code !== codes.get(id)) return jsonResponse(400, flowBody(id, "sent_email"));
      const response = jsonResponse(200, { identity: {} });
      response.headers.append("Set-Cookie", "ory_kratos_session=session-new; Path=/; HttpOnly");
      return response;
    }
    return jsonResponse(404, {});
  };

  const deps: RegistrationDeps = {
    kratosPublicUrl: K,
    permit: { url: INTERNAL, secret: "permit-secret" },
    fetch: fetchFn,
    now: () => NOW,
    codec,
    revokeSession: async (req) => void revoked.push(req.headers.get("cookie") ?? ""),
    clientSource: (_req, peer) => peer,
  };
  const to = (path: string): Call[] => calls.filter((call) => new URL(call.url).pathname === path);
  const kratos = (): Call[] => calls.filter((call) => call.url.startsWith(K));
  return { deps, calls, to, kratos, revoked, options };
}

type Fake = ReturnType<typeof fake>;

function browser() {
  const jar = new Map<string, string>();
  return {
    jar,
    cookie: (): string => [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    apply(response: Response): void {
      for (const header of response.headers.getSetCookie()) {
        const [pair] = header.split(";");
        const at = pair!.indexOf("=");
        if (/Max-Age=0\b/.test(header)) jar.delete(pair!.slice(0, at));
        else jar.set(pair!.slice(0, at), pair!.slice(at + 1));
      }
    },
  };
}

type Browser = ReturnType<typeof browser>;

async function call(f: Fake, b: Browser, path: string, body: unknown, origin = "http://localhost:3000") {
  const request = new Request(`http://localhost:3000${path}`, { method: "POST", headers: { Origin: origin, cookie: b.cookie() }, body: JSON.stringify(body) });
  const response = (await handleRegistration(request, path, "192.0.2.1", f.deps))!;
  b.apply(response);
  return { status: response.status, body: (await response.json()) as any, setCookies: response.headers.getSetCookie() };
}

const send = (f: Fake, b: Browser, then = "passkey", email = EMAIL) => call(f, b, "/auth/registration/code", { email, then });
const resend = (f: Fake, b: Browser) => call(f, b, "/auth/registration/code/resend", { email: EMAIL });
const verify = (f: Fake, b: Browser, code = "123456", extra: Record<string, unknown> = {}) => call(f, b, "/auth/registration/code/verify", { email: EMAIL, code, ...extra });
const procedureOf = async (b: Browser): Promise<RegistrationProcedure> => (await codec.unseal<RegistrationProcedure>(b.jar.get(REGISTRATION_PROCEDURE_COOKIE)!))!;

let warn: Mock<typeof console.warn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe("送信", () => {
  test("送信元 → permit → 照会 → 新しい flow → 送信の順で、宛先は traits と permit_id で渡す", async () => {
    const f = fake();
    const b = browser();
    const sent = await send(f, b);
    expect([sent.status, sent.body]).toEqual([200, { state: "sent" }]);
    expect(f.calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/auth-mail/registration-sources",
      "/auth-mail/permits",
      "/auth-mail/registration-notices",
      "/self-service/registration/browser",
      "/self-service/registration",
    ]);
    expect(f.to("/auth-mail/registration-sources")[0]!.body.source_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(f.to("/auth-mail/permits")[0]!.body).toEqual({ purpose: "registration", recipient: EMAIL });
    expect(f.to("/auth-mail/registration-notices")[0]!.body).toEqual({ permit_id: "permit-1", recipient: EMAIL });
    expect(f.to("/self-service/registration")[0]!.body).toEqual({ method: "code", traits: { email: EMAIL }, csrf_token: "token-flow-1", transient_payload: { permit_id: "permit-1" } });
    // 登録の flow にはブラウザの session cookie を付けない
    expect(f.to("/self-service/registration/browser")[0]!.cookie).toBe("");
    expect(await procedureOf(b)).toMatchObject({ purpose: "registration", then: "passkey", sourceChecked: true, gen: 1 });
    expect(sent.setCookies[0]).toContain("Path=/auth; HttpOnly; SameSite=Lax; Max-Age=3600");
  });

  test("サイトキーと差出人は設定があるときだけ応答に入る", async () => {
    const f = fake();
    const deps = { ...f.deps, turnstileSiteKey: "site-key", mailFrom: "Emumet <no-reply@example>" };
    const request = new Request("http://localhost:3000/auth/registration/code", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: JSON.stringify({ email: EMAIL, then: "done" }) });
    const response = (await handleRegistration(request, "/auth/registration/code", "192.0.2.1", deps))!;
    expect(await response.json()).toEqual({ state: "sent", from: "Emumet <no-reply@example>", site_key: "site-key" });
  });

  test("then は passkey か done だけ。origin が違えば 403 で何も呼ばない", async () => {
    const f = fake();
    expect((await send(f, browser(), "code")).status).toBe(400);
    expect((await call(f, browser(), "/auth/registration/code", { email: EMAIL, then: "done" }, "http://evil.example")).status).toBe(403);
    expect(f.calls).toEqual([]);
  });

  test("手続きのない再送は restart で、何も呼ばない", async () => {
    const f = fake();
    expect((await resend(f, browser())).body).toEqual({ restart: true });
    expect(f.calls).toEqual([]);
  });

  test("判定を通った手続きの再送は、送信元を数え直さない", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    await resend(f, b);
    expect(f.to("/auth-mail/registration-sources")).toHaveLength(1);
    expect(await procedureOf(b)).toMatchObject({ gen: 2, then: "passkey" });
  });

  test("送信元が上限なら permit を取らず「送った後」。次の再送で判定し、通れば permit が断っても次は数えない (A-G7)", async () => {
    let sources = jsonResponse(200, { allowed: false });
    const f = fake({ sources: () => sources.clone(), permit: () => jsonResponse(200, { allowed: false, limit: "interval", retry_after_secs: 42 }) });
    const b = browser();
    expect((await send(f, b)).body).toEqual({ state: "sent" });
    expect(f.to("/auth-mail/permits")).toHaveLength(0);
    expect(await procedureOf(b)).toMatchObject({ gen: 0, sourceChecked: false });

    sources = jsonResponse(200, { allowed: true });
    expect((await resend(f, b)).body).toEqual({ state: "wait", after_secs: 42 });
    expect(await procedureOf(b)).toMatchObject({ gen: 0, sourceChecked: true });
    await resend(f, b);
    expect(f.to("/auth-mail/registration-sources")).toHaveLength(2);
  });

  test("送信元の判定の失敗・時間切れ・送信元が決められないときは permit を取らない", async () => {
    for (const sources of [() => jsonResponse(503, {}), () => null]) {
      const f = fake({ sources });
      expect((await send(f, browser())).body).toEqual({ state: "sent" });
      expect(f.to("/auth-mail/permits")).toHaveLength(0);
    }
    const f = fake();
    const deps = { ...f.deps, clientSource: () => null };
    const request = new Request("http://localhost:3000/auth/registration/code", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: JSON.stringify({ email: EMAIL, then: "done" }) });
    const response = (await handleRegistration(request, "/auth/registration/code", null, deps))!;
    expect(await response.json()).toEqual({ state: "sent" });
    expect(f.calls).toEqual([]);
  });

  test("RD-2: 登録済み・409・503・時間切れは Kratos を呼ばず、cookie の中身と長さは変わらない。応答は同じ", async () => {
    const plain = fake();
    const plainBrowser = browser();
    const unregistered = await send(plain, plainBrowser);

    for (const notices of [() => jsonResponse(200, { notified: true }), () => jsonResponse(409, {}), () => jsonResponse(503, {}), () => null]) {
      const f = fake({ notices });
      const b = browser();
      const answer = await send(f, b);
      expect([answer.status, answer.body]).toEqual([unregistered.status, unregistered.body]);
      expect(f.kratos()).toEqual([]);
      expect(await procedureOf(b)).toMatchObject({ gen: 0, flowId: "", csrfCookie: "" });
      expect(b.jar.get(REGISTRATION_PROCEDURE_COOKIE)!.length).toBe(plainBrowser.jar.get(REGISTRATION_PROCEDURE_COOKIE)!.length);
      // gen 0 の提出は誤りで、Kratos を呼ばない
      expect(await verify(f, b)).toMatchObject({ status: 400, body: { error: "invalid_code" } });
      expect(f.kratos()).toEqual([]);
    }
  });

  test("permit が不許可なら照会も Kratos も呼ばない", async () => {
    const f = fake({ permit: () => jsonResponse(200, { allowed: false }) });
    await send(f, browser());
    expect(f.to("/auth-mail/registration-notices")).toHaveLength(0);
    expect(f.kratos()).toEqual([]);
  });
});

describe("提出", () => {
  test("成功で then を返し、手続きを消し、前の session を失効させ、新しい世代を出す", async () => {
    const f = fake();
    const b = browser();
    await send(f, b, "done");
    const done = await verify(f, b);
    expect([done.status, done.body]).toEqual([200, { next: "oauth", then: "done" }]);
    expect(b.jar.has(REGISTRATION_PROCEDURE_COOKIE)).toBe(false);
    expect(b.jar.get("ory_kratos_session")).toBe("session-new");
    expect(b.jar.get(AUTH_GEN_COOKIE_NAME)).toBeDefined();
    expect(f.revoked).toHaveLength(1);
    const submit = f.to("/self-service/registration").at(-1)!.body;
    expect(submit).toEqual({ method: "code", traits: { email: EMAIL }, code: "123456", csrf_token: "token-flow-1" });
  });

  test("bot_token だけを transient_payload に入れる (ブラウザの transient_payload は通さない)", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    await verify(f, b, "123456", { bot_token: "turnstile", transient_payload: { registration_probe_id: "x" } });
    expect(f.to("/self-service/registration").at(-1)!.body.transient_payload).toEqual({ bot_token: "turnstile" });
    expect((await verify(f, b, "123456", { bot_token: "x".repeat(2049) })).status).toBe(400);
  });

  test("誤り・同じ識別子 (400) は 400、結果不明は 503 で手続きを残す", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    expect(await verify(f, b, "000000")).toMatchObject({ status: 400, body: { error: "invalid_code" } });
    f.options.submit = () => jsonResponse(400, { ui: { messages: [{ id: 4000007 }] } });
    expect((await verify(f, b)).status).toBe(400);
    f.options.submit = () => null;
    expect((await verify(f, b)).status).toBe(503);
    expect(b.jar.has(REGISTRATION_PROCEDURE_COOKIE)).toBe(true);
    expect(f.revoked).toHaveLength(0);
  });

  test("A-4: 登録の経路に method=passkey・profile を直接送ると 400 で、何も呼ばない", async () => {
    const f = fake();
    const bodies = [
      { method: "passkey", traits: { email: EMAIL }, passkey_register: "{}", csrf_token: "x" },
      { method: "profile", traits: { email: EMAIL }, csrf_token: "x" },
    ];
    for (const path of ["/auth/registration/code", "/auth/registration/code/resend", "/auth/registration/code/verify"]) {
      for (const body of bodies) expect((await call(f, browser(), path, body)).status).toBe(400);
    }
    expect(f.calls).toEqual([]);
  });

  test("ログインの手続きの cookie では登録を提出できない", async () => {
    const f = fake();
    const b = browser();
    await send(f, b);
    b.jar.set(REGISTRATION_PROCEDURE_COOKIE, await codec.seal({ ...(await procedureOf(b)), purpose: "login" }));
    expect((await verify(f, b)).status).toBe(400);
  });
});
