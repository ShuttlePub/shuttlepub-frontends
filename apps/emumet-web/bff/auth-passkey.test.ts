// ============================================================
// passkey のログインと設定の追加 (実モードの BFF。計画の PK-1)。偽の Kratos・Emumet と固定の時計で確かめる:
// 呼び出しの順序、UP と UV の検査、手続きの cookie、事前の確認と名前の保存、passkey_remove を送らないこと。
// GET /auth/assurance と送信元の決め方もここで確かめる。
// ============================================================

import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { createHash } from "node:crypto";
import { importCookieKey, sealWithKey, unsealWithKey } from "@shuttlepub/auth-core";
import { AUTH_GEN_COOKIE_NAME } from "./auth-generation.ts";
import { handlePasskey, type PasskeyDeps } from "./auth-passkey.ts";
import { PASSKEY_LOGIN_COOKIE, PASSKEY_SETTINGS_COOKIE, type CookieCodec } from "./auth-proc-cookie.ts";
import { handleAssurance } from "./assurance.ts";
import { clientSource, trustedProxies } from "./client-source.ts";
import { readPasskeyResponse } from "./webauthn-uv.ts";
import { jsonResponse } from "./test-utils.ts";

const K = "http://kratos.test";
const EMUMET = "http://emumet.test";
const NOW = 1_800_000_000_000;

const key = await importCookieKey(btoa("0123456789abcdef0123456789abcdef"));
const codec: CookieCodec = { seal: (data) => sealWithKey(key, data), unseal: (value) => unsealWithKey(key, value) };

// ---------------------------------------------------------------- WebAuthn の応答の fixture

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

const authData = (flags: number): Buffer => Buffer.concat([createHash("sha256").update("localhost").digest(), Buffer.from([flags, 0, 0, 0, 1])]);
const b64 = (value: Buffer): string => value.toString("base64url");
const head = (major: number, length: number): Buffer => (length < 24 ? Buffer.from([(major << 5) | length]) : Buffer.from([(major << 5) | 25, length >> 8, length & 0xff]));
const text = (value: string): Buffer => Buffer.concat([head(3, value.length), Buffer.from(value)]);
const bytes = (value: Buffer): Buffer => Buffer.concat([head(2, value.length), value]);
const attestationObject = (data: Buffer, extra: Buffer[] = []): Buffer =>
  Buffer.concat([head(5, 3 + extra.length / 2), text("fmt"), text("none"), text("attStmt"), head(5, 0), text("authData"), bytes(data), ...extra]);

const assertion = (flags: number): string => JSON.stringify({ id: "cred-1", rawId: "cred-1", type: "public-key", response: { authenticatorData: b64(authData(flags)) } });
const attestation = (flags: number): string =>
  JSON.stringify({ id: "cred-2", rawId: "cred-2", type: "public-key", response: { attestationObject: b64(attestationObject(authData(flags | AT))) } });

// ---------------------------------------------------------------- 偽の上流

type Call = { readonly method: string; readonly url: string; readonly cookie: string; readonly authorization: string; readonly body: any };

type Options = {
  authorize?: (body: any) => Response | null;
  loginSubmit?: () => Response | null;
  settingsFlow?: () => Response | null;
  settingsSubmit?: () => Response | null;
  assurance?: () => Response | null;
  app?: null;
};

function fake(options: Options = {}) {
  const calls: Call[] = [];
  const revoked: string[] = [];
  const unreachable = (): never => {
    throw new TypeError("unreachable");
  };
  const or = (response: Response | null): Response => response ?? unreachable();
  const flow = (id: string, name: string, value: string): Response => {
    const response = jsonResponse(200, {
      id,
      expires_at: new Date(NOW + 3600_000).toISOString(),
      ui: { nodes: [{ attributes: { name: "csrf_token", value: `token-${id}` } }, { attributes: { name, value } }] },
    });
    response.headers.append("Set-Cookie", `csrf_token_x=csrf-${id}; Path=/; HttpOnly`);
    return response;
  };

  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method: init?.method ?? "GET", url: url.href, cookie: headers["Cookie"] ?? "", authorization: headers["Authorization"] ?? "", body });

    if (url.pathname === "/api/v1/auth/settings/authorize") return or(options.authorize ? options.authorize(body) : jsonResponse(200, {}));
    if (url.pathname === "/api/v1/auth/assurance") return or(options.assurance!());
    if (url.pathname === "/self-service/login/browser") return flow("login-1", "passkey_challenge", '{"publicKey":{"challenge":"bG9naW4"}}');
    if (url.pathname === "/self-service/settings/browser") return options.settingsFlow ? or(options.settingsFlow()) : flow("settings-1", "passkey_create_data", '{"publicKey":{"challenge":"c2V0"}}');
    if (url.pathname === "/self-service/login") {
      if (options.loginSubmit) return or(options.loginSubmit());
      const response = jsonResponse(200, { session: {} });
      response.headers.append("Set-Cookie", "ory_kratos_session=session-new; Path=/; HttpOnly");
      return response;
    }
    if (url.pathname === "/self-service/settings") return or(options.settingsSubmit ? options.settingsSubmit() : jsonResponse(200, { state: "success" }));
    return jsonResponse(404, {});
  };

  const deps: PasskeyDeps = {
    kratosPublicUrl: K,
    emumetApiUrl: EMUMET,
    fetch: fetchFn,
    now: () => NOW,
    codec,
    revokeSession: async (req) => void revoked.push(req.headers.get("cookie") ?? ""),
    appAccess: async () => (options.app === null ? null : { accessToken: "jwt", setCookies: [] }),
  };
  const paths = (): string[] => calls.map((call) => new URL(call.url).pathname);
  return { deps, calls, paths, revoked, options };
}

type Fake = ReturnType<typeof fake>;

function browser(initial: Record<string, string> = {}) {
  const jar = new Map(Object.entries(initial));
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

async function call(f: Fake, b: Browser, path: string, body: unknown = {}, origin = "http://localhost:3000") {
  const request = new Request(`http://localhost:3000${path}`, { method: "POST", headers: { Origin: origin, cookie: b.cookie() }, body: JSON.stringify(body) });
  const response = (await handlePasskey(request, path, f.deps))!;
  b.apply(response);
  return { status: response.status, body: (await response.json()) as any };
}

const signedIn = () => browser({ ory_kratos_session: "session-1" });

let warn: Mock<typeof console.warn>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

// ---------------------------------------------------------------- UP と UV

describe("UP と UV の読み取り", () => {
  test("ログインは authenticatorData、追加は attestationObject の authData の flags を読む", () => {
    expect(readPasskeyResponse("assertion", assertion(UP | UV))).toEqual({ rawId: "cred-1", verified: true });
    expect(readPasskeyResponse("attestation", attestation(UP | UV))).toEqual({ rawId: "cred-2", verified: true });
    for (const flags of [UP, UV, 0]) {
      expect(readPasskeyResponse("assertion", assertion(flags))).toMatchObject({ verified: false });
      expect(readPasskeyResponse("attestation", attestation(flags))).toMatchObject({ verified: false });
    }
  });

  test("形の違うものは null (authData が 2 つ・切れた CBOR・長さ不定・文字列でない)", () => {
    const wrap = (object: Buffer): string => JSON.stringify({ rawId: "c", response: { attestationObject: b64(object) } });
    const twice = attestationObject(authData(UP | AT), [text("authData"), bytes(authData(UP | UV | AT))]);
    expect(readPasskeyResponse("attestation", wrap(twice))).toBeNull();
    expect(readPasskeyResponse("attestation", wrap(attestationObject(authData(UP | UV)).subarray(0, 20)))).toBeNull();
    expect(readPasskeyResponse("attestation", wrap(Buffer.from([0xbf, 0xff])))).toBeNull();
    expect(readPasskeyResponse("assertion", "not json")).toBeNull();
    expect(readPasskeyResponse("assertion", 42)).toBeNull();
    expect(readPasskeyResponse("assertion", JSON.stringify({ rawId: "c", response: { authenticatorData: b64(Buffer.alloc(10)) } }))).toBeNull();
  });
});

// ---------------------------------------------------------------- ログイン

describe("passkey のログイン", () => {
  test("options は session cookie なしの flow で、csrf と flow を封印し options だけを返す", async () => {
    const f = fake();
    const b = browser({ ory_kratos_session: "old" });
    const answer = await call(f, b, "/auth/login/passkey/options");
    expect(answer).toEqual({ status: 200, body: { options: '{"publicKey":{"challenge":"bG9naW4"}}' } });
    expect(f.calls[0]).toMatchObject({ url: `${K}/self-service/login/browser`, cookie: "" });
    expect(await codec.unseal<object>(b.jar.get(PASSKEY_LOGIN_COOKIE)!)).toMatchObject({ purpose: "pk_login", flowId: "login-1", csrfCookie: "csrf_token_x=csrf-login-1", csrfToken: "token-login-1" });
  });

  test("提出は封印した flow に csrf を付けて原文のまま出し、cookie を消して新しい世代を出す", async () => {
    const f = fake();
    const b = browser({ ory_kratos_session: "old" });
    await call(f, b, "/auth/login/passkey/options");
    const credential = assertion(UP | UV);
    expect(await call(f, b, "/auth/login/passkey", { credential })).toEqual({ status: 200, body: { next: "authorize" } });
    expect(f.calls.at(-1)).toMatchObject({ url: `${K}/self-service/login?flow=login-1`, cookie: "csrf_token_x=csrf-login-1", body: { method: "passkey", passkey_login: credential, csrf_token: "token-login-1" } });
    expect(b.jar.has(PASSKEY_LOGIN_COOKIE)).toBe(false);
    expect(b.jar.get("ory_kratos_session")).toBe("session-new");
    expect(b.jar.get(AUTH_GEN_COOKIE_NAME)).toBeDefined();
    expect(f.revoked).toHaveLength(1);
  });

  test("UV だけ・UP だけが欠ける提出は 400 uv_required で、Kratos に出さない", async () => {
    for (const flags of [UP, UV]) {
      const f = fake();
      const b = browser();
      await call(f, b, "/auth/login/passkey/options");
      expect(await call(f, b, "/auth/login/passkey", { credential: assertion(flags) })).toEqual({ status: 400, body: { error: "uv_required" } });
      expect(f.paths()).toEqual(["/self-service/login/browser"]);
    }
  });

  test("手続きの cookie がない・期限切れは 409。Kratos の拒否は 400、結果不明は 503 で、どちらも cookie を消す", async () => {
    const f = fake();
    expect((await call(f, browser(), "/auth/login/passkey", { credential: assertion(UP | UV) })).status).toBe(409);
    expect(f.calls).toEqual([]);

    const b = browser();
    await call(f, b, "/auth/login/passkey/options");
    f.deps = { ...f.deps, now: () => NOW + 3600_000 };
    expect((await call(f, b, "/auth/login/passkey", { credential: assertion(UP | UV) })).status).toBe(409);

    for (const [loginSubmit, status] of [[() => jsonResponse(400, {}), 400], [() => null, 503], [() => jsonResponse(502, {}), 503]] as const) {
      const g = fake({ loginSubmit });
      const c = browser();
      await call(g, c, "/auth/login/passkey/options");
      expect((await call(g, c, "/auth/login/passkey", { credential: assertion(UP | UV) })).status).toBe(status);
      expect(c.jar.has(PASSKEY_LOGIN_COOKIE)).toBe(false);
      expect(g.revoked).toHaveLength(0);
    }
  });

  test("origin が違えば 403 で何も呼ばない", async () => {
    const f = fake();
    for (const path of ["/auth/login/passkey/options", "/auth/login/passkey", "/auth/passkey/options", "/auth/passkey"]) {
      expect((await call(f, signedIn(), path, {}, "http://evil.example")).status).toBe(403);
    }
    expect(f.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------- 設定の追加

describe("passkey の追加", () => {
  const register = (f: Fake, b: Browser, flags = UP | UV) => call(f, b, "/auth/passkey", { credential: attestation(flags), name: "Pixel 8" });

  test("options: 名前なしの authorize (JWT と Kratos session) → settings の flow → options", async () => {
    const f = fake();
    const b = signedIn();
    expect(await call(f, b, "/auth/passkey/options")).toEqual({ status: 200, body: { options: '{"publicKey":{"challenge":"c2V0"}}' } });
    expect(f.paths()).toEqual(["/api/v1/auth/settings/authorize", "/self-service/settings/browser"]);
    expect(f.calls[0]).toMatchObject({ authorization: "Bearer jwt", cookie: "ory_kratos_session=session-1", body: { op: "passkey_add" } });
    expect(f.calls[1]).toMatchObject({ cookie: "ory_kratos_session=session-1" });
    expect(b.jar.has(PASSKEY_SETTINGS_COOKIE)).toBe(true);
  });

  test("提出: UP・UV と cookie → 名前入りの authorize (rawId) → Kratos へ passkey_settings_register だけ", async () => {
    const f = fake();
    const b = signedIn();
    await call(f, b, "/auth/passkey/options");
    f.calls.length = 0;
    const credential = attestation(UP | UV);
    expect(await call(f, b, "/auth/passkey", { credential, name: "Pixel 8" })).toEqual({ status: 200, body: {} });
    expect(f.paths()).toEqual(["/api/v1/auth/settings/authorize", "/self-service/settings"]);
    expect(f.calls[0]).toMatchObject({ authorization: "Bearer jwt", cookie: "ory_kratos_session=session-1", body: { op: "passkey_add", passkey: { credential_id: "cred-2", name: "Pixel 8" } } });
    expect(f.calls[1]).toMatchObject({
      url: `${K}/self-service/settings?flow=settings-1`,
      cookie: "ory_kratos_session=session-1; csrf_token_x=csrf-settings-1",
      body: { method: "passkey", passkey_settings_register: credential, csrf_token: "token-settings-1" },
    });
    expect(Object.keys(f.calls[1]!.body)).not.toContain("passkey_remove");
    expect(b.jar.has(PASSKEY_SETTINGS_COOKIE)).toBe(false);
  });

  test("UV か UP が欠ければ 400、手続きの cookie がなければ 409。どちらも authorize も Kratos も呼ばない", async () => {
    for (const flags of [UP, UV]) {
      const f = fake();
      const b = signedIn();
      await call(f, b, "/auth/passkey/options");
      f.calls.length = 0;
      expect(await register(f, b, flags)).toEqual({ status: 400, body: { error: "uv_required" } });
      expect(f.calls).toEqual([]);
    }
    const f = fake();
    expect((await register(f, signedIn())).status).toBe(409);
    expect(f.calls).toEqual([]);
  });

  test("期限の切れた手続きの cookie は 409。authorize も Kratos も呼ばない", async () => {
    const f = fake();
    const b = signedIn();
    await call(f, b, "/auth/passkey/options");
    f.calls.length = 0;
    f.deps = { ...f.deps, now: () => NOW + 3600_000 };
    expect(await register(f, b)).toEqual({ status: 409, body: { error: "no_procedure" } });
    expect(f.calls).toEqual([]);
  });

  test("authorize の拒否・失敗: options では flow を作らず、提出では Kratos に出さない", async () => {
    const refusals: [() => Response | null, number, string][] = [
      [() => jsonResponse(403, { code: "reauth_required" }), 403, "reauth_required"],
      [() => jsonResponse(409, { code: "credential_exists" }), 409, "credential_exists"],
      [() => jsonResponse(422, { code: "invalid_name" }), 400, "invalid_name"],
      [() => jsonResponse(503, { code: "assurance_unavailable" }), 503, "temporarily_unavailable"],
      [() => null, 503, "temporarily_unavailable"],
    ];
    for (const [authorize, status, error] of refusals) {
      const first = fake({ authorize });
      const b = signedIn();
      expect(await call(first, b, "/auth/passkey/options")).toEqual({ status, body: { error } });
      expect(first.paths()).toEqual(["/api/v1/auth/settings/authorize"]);
      expect(b.jar.has(PASSKEY_SETTINGS_COOKIE)).toBe(false);

      const f = fake({ authorize: (body) => (body.passkey ? authorize() : jsonResponse(200, {})) });
      const c = signedIn();
      await call(f, c, "/auth/passkey/options");
      expect((await register(f, c)).status).toBe(status);
      expect(f.paths()).not.toContain("/self-service/settings");
      expect(c.jar.has(PASSKEY_SETTINGS_COOKIE)).toBe(false);
    }
  });

  test("app session がなければ 401、Kratos session がなければ 403 で、何も呼ばない", async () => {
    const f = fake({ app: null });
    expect((await call(f, signedIn(), "/auth/passkey/options")).status).toBe(401);
    const g = fake();
    expect((await call(g, browser(), "/auth/passkey/options")).status).toBe(403);
    expect([...f.calls, ...g.calls]).toEqual([]);
  });

  test("Kratos の拒否 (hook・privileged 切れ) は status をそのまま返し、5xx・時間切れは 503", async () => {
    for (const [settingsSubmit, status] of [[() => jsonResponse(400, {}), 400], [() => jsonResponse(403, {}), 403], [() => jsonResponse(500, {}), 503], [() => null, 503]] as const) {
      const f = fake({ settingsSubmit });
      const b = signedIn();
      await call(f, b, "/auth/passkey/options");
      expect((await register(f, b)).status).toBe(status);
      expect(b.jar.has(PASSKEY_SETTINGS_COOKIE)).toBe(false);
    }
    const f = fake({ settingsFlow: () => jsonResponse(403, {}) });
    expect((await call(f, signedIn(), "/auth/passkey/options")).status).toBe(403);
  });
});

// ---------------------------------------------------------------- GET /auth/assurance

describe("GET /auth/assurance", () => {
  const get = async (f: Fake) => {
    const request = new Request("http://localhost:3000/auth/assurance", { headers: { cookie: "ory_kratos_session=session-1" } });
    const response = (await handleAssurance(request, "/auth/assurance", f.deps))!;
    return { status: response.status, body: (await response.json()) as any };
  };

  test("画面に要る値だけを返す", async () => {
    const f = fake({
      assurance: () =>
        jsonResponse(200, {
          kratos_session_id: "secret-session",
          second_step_configured: true,
          second_step_methods: ["lookup_secret"],
          has_passkey: false,
          second_step_pending: false,
          reauth_methods: ["code_second_step"],
          recovery_codes_left: 3,
        }),
    });
    expect(await get(f)).toEqual({
      status: 200,
      body: { admin_entry: null, verified_until: null, reauth_methods: ["code_second_step"], second_step_methods: ["lookup_secret"], second_step_pending: false, recovery_codes_left: 3 },
    });
    expect(f.calls[0]).toMatchObject({ authorization: "Bearer jwt", cookie: "ory_kratos_session=session-1" });
  });

  test("app session がなければ 401、E5 の 403 は 403、ほかは 503", async () => {
    expect((await get(fake({ app: null }))).status).toBe(401);
    expect((await get(fake({ assurance: () => jsonResponse(403, {}) }))).status).toBe(403);
    expect((await get(fake({ assurance: () => jsonResponse(503, {}) }))).status).toBe(503);
    expect((await get(fake({ assurance: () => null }))).status).toBe(503);
  });
});

// ---------------------------------------------------------------- 送信元

describe("登録の送信元", () => {
  const of = (peer: string | null, forwarded: string | null, trusted = "") => clientSource(peer, forwarded, trustedProxies(trusted));

  test("信頼しない接続元の X-Forwarded-For は使わない", () => {
    for (const forwarded of [null, "192.0.2.1", "bad"]) expect(of("198.51.100.8", forwarded, "127.0.0.1")).toBe("198.51.100.8");
  });

  test("信頼する proxy の末尾を除いた値を使い、先頭の偽の値は使わない", () => {
    expect(of("127.0.0.1", "192.0.2.2", "127.0.0.1")).toBe("192.0.2.2");
    expect(of("127.0.0.1", "203.0.113.99, 192.0.2.1, 10.0.0.1", "127.0.0.1,10.0.0.1")).toBe("192.0.2.1");
    expect(of("::ffff:127.0.0.1", "::ffff:192.0.2.1", "127.0.0.1")).toBe("192.0.2.1");
  });

  test("信頼する proxy の header が誤り・設定が誤りなら決めない。接続元がなければ 1 つにまとめる", () => {
    for (const forwarded of [null, "", "bad", "192.0.2.1:99", "192.0.2.1,,10.0.0.1", Array(17).fill("192.0.2.1").join(","), " ".repeat(1025)]) {
      expect(of("127.0.0.1", forwarded, "127.0.0.1")).toBeNull();
    }
    for (const config of ["*", "0.0.0.0/0", "127.0.0.1,", "hostname", Array(33).fill("127.0.0.1").join(",")]) {
      expect(trustedProxies(config)).toBeNull();
      expect(of("198.51.100.8", null, config)).toBeNull();
    }
    expect(of(null, null)).toBe("unknown");
  });

  test("IPv6 は /64 でまとめる", () => {
    expect(of("2001:db8:1:2::1", null)).toBe(of("2001:db8:1:2:ffff::abcd", null));
    expect(of("2001:db8:1:2::1", null)).not.toBe(of("2001:db8:1:3::1", null));
  });
});
