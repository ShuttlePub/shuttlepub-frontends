// ============================================================
// RE-04 (U8) 認証世代 (emumet-web の実モード): B-G1〜B-G4
// 押した時点より前に始まった A の callback・作られた応答・refresh の書き戻しが、A の session を復活させない。
// ============================================================

import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { createSessionAdapter, type AppSession, type SessionAdapterConfig } from "@shuttlepub/auth-bun";
import {
  AUTH_GEN_COOKIE_NAME,
  clearGenerationCookie,
  currentGeneration,
  handleCallback,
  handleSessionRequest,
  isCurrentGeneration,
  newGenerationCookie,
  pendingWithGeneration,
  withGeneration,
  type CallbackDeps,
  type GenPending,
  type GenSession,
  type SessionRequestDeps,
} from "./auth-generation.ts";
import { resumeFrom, resumeReturnTo, type OAuthResume } from "./oauth-resume.ts";
import { createYogaHandler } from "./server.ts";
import { createMockEmumetClient } from "./emumet/mock.ts";
import { jsonResponse, stubFetch } from "./test-utils.ts";

const FIXED_KEY_BASE64 = btoa("0123456789abcdef0123456789abcdef");
const config: SessionAdapterConfig = {
  cookieSecretBase64: FIXED_KEY_BASE64,
  sessionCookieName: "ratcap_session",
  isSecureOrigin: false,
  hydraPublicUrl: "http://hydra.test",
  hydraClientId: "test-client",
  hydraClientSecret: "test-secret",
  refreshSkewSeconds: 60,
};
const adapter = createSessionAdapter(config);

const originalFetch = globalThis.fetch;
let log: Mock<typeof console.log>;
beforeEach(() => {
  log = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
  Object.assign(globalThis, { fetch: originalFetch });
});

const now = (): number => Math.floor(Date.now() / 1000);

function sessionOf(overrides: Partial<GenSession> = {}): GenSession {
  return {
    v: 1,
    sub: "user-A",
    email: "a@example.com",
    accessToken: "access-A",
    refreshToken: "refresh-A",
    tokenType: "Bearer",
    scope: "openid offline_access",
    expiresAt: now() + 3600,
    gen: "gen-A",
    ...overrides,
  };
}

async function sessionCookie(session: GenSession): Promise<string> {
  const header = await adapter.sealSessionCookie(session);
  return header.split(";")[0] as string;
}

function request(path: string, cookie: string | null, init: RequestInit = {}): Request {
  return new Request(`http://localhost${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), ...(cookie === null ? {} : { cookie }) } });
}

const GENERATION_CASES: ReadonlyArray<{ readonly name: string; readonly gens: readonly string[]; readonly sessionGen: string | undefined; readonly valid: boolean }> = [
  { name: "一致", gens: ["gen-A"], sessionGen: "gen-A", valid: true },
  { name: "不一致", gens: ["gen-B"], sessionGen: "gen-A", valid: false },
  { name: "世代の cookie がない", gens: [], sessionGen: "gen-A", valid: false },
  { name: "session に世代がない (世代を持たない既存の session)", gens: ["gen-A"], sessionGen: undefined, valid: false },
  { name: "session の世代が空", gens: ["gen-A"], sessionGen: "", valid: false },
  { name: "世代の cookie が空", gens: [""], sessionGen: "", valid: false },
  { name: "世代の cookie が複数 (cookie tossing)", gens: ["gen-A", "gen-A"], sessionGen: "gen-A", valid: false },
  { name: "世代の cookie が複数で値が違う", gens: ["gen-B", "gen-A"], sessionGen: "gen-A", valid: false },
];

function cookieHeader(gens: readonly string[], extra: string | null = null): string | null {
  const parts = [...(extra === null ? [] : [extra]), ...gens.map((gen) => `${AUTH_GEN_COOKIE_NAME}=${gen}`)];
  return parts.length === 0 ? null : parts.join("; ");
}

type GqlBody = { data?: { accounts?: unknown } | null; errors?: { extensions?: { code?: string } }[] };

async function postGraphql(handler: (req: Request) => Promise<Response>, cookie: string | null): Promise<{ setCookies: string[]; body: GqlBody }> {
  const response = await handler(request("/graphql", cookie, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "{ accounts { items { id name } } }" }) }));
  return { setCookies: response.headers.getSetCookie(), body: (await response.json()) as GqlBody };
}

describe("B-G1 世代の照合 (全部の読み手)", () => {
  test("isCurrentGeneration: 一致したときだけ true。不一致・欠落・空・重複はどれも false", () => {
    for (const item of GENERATION_CASES) {
      const req = request("/auth/session", cookieHeader(item.gens));
      expect(isCurrentGeneration(req, item.sessionGen === undefined ? {} : { gen: item.sessionGen }), item.name).toBe(item.valid);
    }
  });

  test("GET /auth/session: 世代が合わなければ 401 で、Set-Cookie は出さない (refresh も呼ばない)", async () => {
    for (const item of GENERATION_CASES) {
      let refreshed = 0;
      const deps: SessionRequestDeps = {
        getSession: async () => sessionOf(item.sessionGen === undefined ? { gen: undefined } : { gen: item.sessionGen, expiresAt: now() + 5 }),
        refresh: async () => {
          refreshed += 1;
          return null;
        },
        isExpiringSoon: () => true,
        setSessionCookie: async () => {},
        clearSessionCookie: () => "ratcap_session=; Max-Age=0",
      };
      const response = await handleSessionRequest(request("/auth/session", cookieHeader(item.gens, "ratcap_session=x")), deps);
      expect(response.status, item.name).toBe(item.valid ? 200 : 401);
      if (!item.valid) {
        expect(response.headers.getSetCookie(), item.name).toEqual([]);
        expect(refreshed, item.name).toBe(0);
      }
    }
  });

  test("GraphQL (withGeneration): 世代が合わなければ UNAUTHENTICATED で Set-Cookie も出さない。合えば認証済み", async () => {
    const handler = createYogaHandler(withGeneration(adapter), () => createMockEmumetClient());
    for (const item of GENERATION_CASES) {
      const cookie = cookieHeader(item.gens, await sessionCookie(sessionOf(item.sessionGen === undefined ? { gen: undefined } : { gen: item.sessionGen })));
      const { setCookies, body } = await postGraphql(handler, cookie);
      if (item.valid) {
        expect(body.errors, item.name).toBeUndefined();
        expect(body.data?.accounts, item.name).toBeDefined();
      } else {
        expect(body.errors?.[0]?.extensions?.code, item.name).toBe("UNAUTHENTICATED");
        expect(setCookies, item.name).toEqual([]);
      }
    }
  });

  test("世代を持たない session は、ほかの項目が正しくても未認証 (ログインし直し)", async () => {
    const handler = createYogaHandler(withGeneration(adapter), () => createMockEmumetClient());
    const withoutGen = sessionOf();
    delete withoutGen.gen;
    const { body } = await postGraphql(handler, cookieHeader(["gen-A"], await sessionCookie(withoutGen)));
    expect(body.errors?.[0]?.extensions?.code).toBe("UNAUTHENTICATED");
  });
});

describe("B-G2 / B-G3 refresh の書き戻しは session cookie だけで、世代は変わらない", () => {
  test("B-G2 handleSessionRequest: refresh (偽物) の結果の Set-Cookie は ratcap_session だけ。gen は元のまま", async () => {
    const original = sessionOf({ expiresAt: now() + 10 });
    const deps: SessionRequestDeps = {
      getSession: async () => original,
      // refreshWithHydra と同じく、元の session を展開して返す
      refresh: async (session) => ({ ...session, accessToken: "access-A2", expiresAt: now() + 3600 }),
      isExpiringSoon: () => true,
      setSessionCookie: async (headers, session) => {
        headers.append("Set-Cookie", await adapter.sealSessionCookie(session));
      },
      clearSessionCookie: () => "ratcap_session=; Max-Age=0",
    };
    const response = await handleSessionRequest(request("/auth/session", cookieHeader(["gen-A"], "ratcap_session=x")), deps);
    expect(response.status).toBe(200);
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toStartWith("ratcap_session=");
    const written = await adapter.getSession(request("/", cookieHeader([], (cookies[0] as string).split(";")[0] as string)));
    expect((written as GenSession | null)?.gen).toBe("gen-A");
    expect(written?.accessToken).toBe("access-A2");
  });

  test("B-G2 refresh が失敗して期限切れなら、session cookie の削除だけ (世代の cookie は触らない)", async () => {
    const deps: SessionRequestDeps = {
      getSession: async () => sessionOf({ expiresAt: now() - 1 }),
      refresh: async () => null,
      isExpiringSoon: () => true,
      setSessionCookie: async () => {},
      clearSessionCookie: () => "ratcap_session=; Max-Age=0",
    };
    const response = await handleSessionRequest(request("/auth/session", cookieHeader(["gen-A"])), deps);
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual(["ratcap_session=; Max-Age=0"]);
  });

  test("B-G3 createYogaHandler(withGeneration(createSessionAdapter(偽 Hydra))): GraphQL の refresh も ratcap_session だけを書き、gen は変わらない", async () => {
    stubFetch((call) => (call.url === "http://hydra.test/oauth2/token"
      ? jsonResponse(200, { access_token: "access-A2", refresh_token: "refresh-A2", expires_in: 3600, scope: "openid offline_access", token_type: "Bearer" })
      : jsonResponse(500, {})));
    const handler = createYogaHandler(withGeneration(adapter), () => createMockEmumetClient());
    const cookie = cookieHeader(["gen-A"], await sessionCookie(sessionOf({ expiresAt: now() + 10 })));
    const { setCookies, body } = await postGraphql(handler, cookie);
    expect(body.errors).toBeUndefined();
    expect(setCookies).toHaveLength(1);
    expect(setCookies[0]).toStartWith("ratcap_session=");
    const written = await adapter.getSession(request("/", cookieHeader([], (setCookies[0] as string).split(";")[0] as string)));
    expect((written as GenSession | null)?.gen).toBe("gen-A");
    expect(written?.accessToken).toBe("access-A2");
  });
});

describe("B-G4 callback・ログイン・oauth/start の世代", () => {
  function pending(gen: string | undefined, overrides: Partial<GenPending> = {}): GenPending {
    return { v: 1, state: "st-1", codeVerifier: "verifier-1", returnTo: "/oauth2/consent?consent_challenge=abc", expiresAt: now() + 300, ...(gen === undefined ? {} : { gen }), ...overrides };
  }

  function callbackDeps(pendingValue: GenPending | null, exchanged: string[], sessions: AppSession[]): CallbackDeps {
    return {
      hydra: { publicUrl: "http://hydra.test", clientId: "c", clientSecret: "s", redirectUri: "http://app.test/auth/callback" },
      emumetApiUrl: "http://emumet.test",
      fetch: async (input, init) => {
        // 同じ主体の Kratos session と交換した token が届くときだけ、assurance は成功する
        if (String(input) === "http://emumet.test/api/v1/auth/assurance") {
          const headers = init?.headers as Record<string, string>;
          return headers["Cookie"] === "ory_kratos_session=session-A" && headers["Authorization"] === "Bearer access-new"
            ? jsonResponse(200, { kratos_session_id: "ks-1" })
            : jsonResponse(403, { code: "identity_session_missing" });
        }
        exchanged.push(String(input));
        return jsonResponse(200, { access_token: "access-new", refresh_token: "refresh-new", expires_in: 3600, scope: "openid", token_type: "Bearer" });
      },
      getPending: async () => pendingValue,
      setSessionCookie: async (headers, session) => {
        sessions.push(session);
        headers.append("Set-Cookie", "ratcap_session=SEALED; Path=/; HttpOnly; SameSite=Lax");
      },
      clearOAuthCookie: () => "ratcap_oauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
    };
  }

  const CALLBACK = "/auth/callback?code=code-1&state=st-1";

  test("世代なし・不一致・pending の世代が空・世代の cookie が複数 → invalid_state で token の交換は 0 回。session も書かない", async () => {
    const cases: ReadonlyArray<{ readonly name: string; readonly gens: readonly string[]; readonly pendingGen: string | undefined }> = [
      { name: "世代の cookie なし", gens: [], pendingGen: "gen-A" },
      { name: "不一致", gens: ["gen-B"], pendingGen: "gen-A" },
      { name: "pending の世代が空 (世代を持たない oauth/start)", gens: ["gen-B"], pendingGen: "" },
      { name: "pending に世代がない", gens: ["gen-B"], pendingGen: undefined },
      { name: "世代の cookie が複数", gens: ["gen-A", "gen-A"], pendingGen: "gen-A" },
    ];
    for (const item of cases) {
      const exchanged: string[] = [];
      const sessions: AppSession[] = [];
      const response = await handleCallback(request(CALLBACK, cookieHeader(item.gens, "ratcap_oauth=x")), callbackDeps(pending(item.pendingGen), exchanged, sessions));
      expect(response.status, item.name).toBe(302);
      expect(response.headers.get("location"), item.name).toBe("/login?error=invalid_state");
      expect(response.headers.getSetCookie(), item.name).toEqual(["ratcap_oauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"]);
      expect(exchanged, item.name).toHaveLength(0);
      expect(sessions, item.name).toHaveLength(0);
    }
  });

  test("一致すれば token を交換し、session に gen を引き継ぐ。世代の cookie は書かない。PendingOAuth の cookie は消す", async () => {
    const exchanged: string[] = [];
    const sessions: AppSession[] = [];
    const response = await handleCallback(request(CALLBACK, cookieHeader(["gen-A"], "ratcap_oauth=x; ory_kratos_session=session-A")), callbackDeps(pending("gen-A"), exchanged, sessions));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/oauth2/consent?consent_challenge=abc");
    expect(exchanged).toEqual(["http://hydra.test/oauth2/token"]);
    expect(sessions).toHaveLength(1);
    expect((sessions[0] as GenSession).gen).toBe("gen-A");
    expect((sessions[0] as GenSession).ks).toBe("ks-1");
    expect(sessions[0]?.accessToken).toBe("access-new");
    const cookies = response.headers.getSetCookie();
    expect(cookies.map((cookie) => cookie.split("=")[0])).toEqual(["ratcap_session", "ratcap_oauth"]);
    expect(cookies.join("\n")).not.toContain(AUTH_GEN_COOKIE_NAME);
  });

  test("state の不一致・pending なしは invalid_state。Hydra の error は state・世代・期限の後でだけ使う。missing_params・state_expired・token_exchange_failed", async () => {
    const exchanged: string[] = [];
    const run = (path: string, pendingValue: GenPending | null, fetchStatus = 200): Promise<Response> =>
      handleCallback(request(path, cookieHeader(["gen-A"])), {
        ...callbackDeps(pendingValue, [], []),
        fetch: async (input) => {
          exchanged.push(String(input));
          return jsonResponse(fetchStatus, fetchStatus === 200 ? { access_token: "a", expires_in: 1, scope: "", token_type: "Bearer" } : {});
        },
      });
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await run("/auth/callback?code=c&state=other", pending("gen-A"))).headers.get("location")).toBe("/login?error=invalid_state");
      expect((await run(CALLBACK, null)).headers.get("location")).toBe("/login?error=invalid_state");
      expect((await run("/auth/callback?error=access_denied&state=st-1", pending("gen-A"))).headers.get("location")).toBe("/login?error=access_denied");
      expect((await run("/auth/callback?error=access_denied", pending("gen-A"))).headers.get("location")).toBe("/login?error=missing_params");
      expect((await run("/auth/callback?error=access_denied&state=other", pending("gen-A"))).headers.get("location")).toBe("/login?error=invalid_state");
      expect((await run("/auth/callback?error=access_denied&state=st-1", null)).headers.get("location")).toBe("/login?error=invalid_state");
      expect((await run("/auth/callback?error=access_denied&state=st-1", pending("gen-A", { expiresAt: now() - 1 }))).headers.get("location")).toBe("/login?error=state_expired");
      expect((await run("/auth/callback?code=c", pending("gen-A"))).headers.get("location")).toBe("/login?error=missing_params");
      expect((await run(CALLBACK, pending("gen-A", { expiresAt: now() - 1 }))).headers.get("location")).toBe("/login?error=state_expired");
      expect(exchanged).toHaveLength(0);
      expect((await run(CALLBACK, pending("gen-A"), 400)).headers.get("location")).toBe("/login?error=token_exchange_failed");
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("assurance が 200 でなければ session を書かない: 403 は subject_mismatch、503・時間切れ・session の id の欠落は assurance_unavailable", async () => {
    const answers: ReadonlyArray<readonly [string, () => Response, string]> = [
      ["403", () => jsonResponse(403, { code: "subject_mismatch", detail: "upstream-secret" }), "subject_mismatch"],
      ["503", () => jsonResponse(503, { detail: "upstream-secret" }), "assurance_unavailable"],
      ["時間切れ", () => { throw new DOMException("timed out", "TimeoutError"); }, "assurance_unavailable"],
      ["200 だが kratos_session_id がない", () => jsonResponse(200, {}), "assurance_unavailable"],
    ];
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const [name, answer, reason] of answers) {
        const exchanged: string[] = [];
        const sessions: AppSession[] = [];
        const deps = callbackDeps(pending("gen-A"), exchanged, sessions);
        const response = await handleCallback(request(CALLBACK, cookieHeader(["gen-A"], "ory_kratos_session=session-A")), {
          ...deps,
          fetch: async (input, init) => (String(input).startsWith("http://emumet.test/") ? answer() : deps.fetch!(input, init)),
        });
        expect(response.headers.get("location"), name).toBe(`/login?error=${reason}`);
        expect(response.headers.getSetCookie(), name).toEqual(["ratcap_oauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"]);
        expect(exchanged, name).toHaveLength(1);
        expect(sessions, name).toHaveLength(0);
      }
      const logged = errorSpy.mock.calls.flat().join("\n");
      for (const secret of ["upstream-secret", "access-new", "refresh-new", "session-A", "code-1"]) expect(logged).not.toContain(secret);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("A2a-U(xii): callback のログに email・上流の本文・認可エラーの説明を出さない (console のどの段にも)", async () => {
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map((arg) => Bun.inspect(arg, { depth: 10 })).join(" "))),
    );
    try {
      const email = "callback-mail@marker.example";
      const idToken = `header.${Buffer.from(JSON.stringify({ sub: "sub-marker", email })).toString("base64url")}.signature`;
      const run = async (path: string, tokenResponse: () => Response): Promise<{ location: string | null; sessions: AppSession[] }> => {
        const sessions: AppSession[] = [];
        const deps = callbackDeps(pending("gen-A"), [], sessions);
        const response = await handleCallback(request(path, cookieHeader(["gen-A"], "ory_kratos_session=session-A")), {
          ...deps,
          fetch: async (input, init) => (String(input).startsWith("http://emumet.test/") ? deps.fetch!(input, init) : tokenResponse()),
        });
        return { location: response.headers.get("location"), sessions };
      };

      const success = await run(CALLBACK, () => jsonResponse(200, { access_token: "access-new", refresh_token: "refresh-new", id_token: idToken, expires_in: 3600, scope: "openid", token_type: "Bearer" }));
      // email は id_token から読めている (ログに出せる状態で確かめる)
      expect(success.sessions[0]?.email).toBe(email);
      const failed = await run(CALLBACK, () => jsonResponse(400, { error: "invalid_grant", error_description: "token-body-marker" }));
      expect(failed.location).toBe("/login?error=token_exchange_failed");
      const denied = await run("/auth/callback?error=access_denied&error_description=authorize-description-marker&state=st-1", () => jsonResponse(500, {}));
      expect(denied.location).toBe("/login?error=access_denied");

      const logged = lines.join("\n");
      // 対照: 段の名前の行は取れている
      expect(logged).toContain("stage=token status=400");
      expect(logged).toContain("stage=authorize");
      for (const secret of [email, idToken, "token-body-marker", "invalid_grant", "authorize-description-marker", "access-new", "refresh-new", "session-A"]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("assurance が 200 なら、admin_entry の 4 値のどれでも session を発行する (入場の判定は callback でしない)", async () => {
    for (const adminEntry of ["enter", "setup", "reauth", "unavailable"]) {
      const sessions: AppSession[] = [];
      const deps = callbackDeps(pending("gen-A"), [], sessions);
      const response = await handleCallback(request(CALLBACK, cookieHeader(["gen-A"], "ory_kratos_session=session-A")), {
        ...deps,
        fetch: async (input, init) => (String(input).startsWith("http://emumet.test/") ? jsonResponse(200, { kratos_session_id: "ks-1", admin_entry: adminEntry }) : deps.fetch!(input, init)),
      });
      expect(response.headers.get("location"), adminEntry).toBe("/oauth2/consent?consent_challenge=abc");
      expect((sessions[0] as GenSession).ks, adminEntry).toBe("ks-1");
    }
  });

  test("second_step_required は token を交換せず、戻り先を再開の cookie に残す (期限は元の認可と 600 秒の早い方)", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const [ttl, expected] of [[300, 300], [3000, 600]] as const) {
        const exchanged: string[] = [];
        const resumes: OAuthResume[] = [];
        const at = now();
        const response = await handleCallback(request("/auth/callback?error=second_step_required&state=st-1", cookieHeader(["gen-A"])), {
          ...callbackDeps(pending("gen-A", { expiresAt: at + ttl }), exchanged, []),
          now: () => at,
          setResumeCookie: async (headers, resume) => {
            resumes.push(resume);
            headers.append("Set-Cookie", "ratcap_oauth=RESUME");
          },
        });
        expect(response.headers.get("location")).toBe("/login?error=second_step_required");
        expect(response.headers.getSetCookie()).toEqual(["ratcap_oauth=RESUME"]);
        expect(resumes).toEqual([{ resume: true, returnTo: "/oauth2/consent?consent_challenge=abc", gen: "gen-A", expiresAt: at + expected }]);
        expect(exchanged).toHaveLength(0);
      }
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("再開の戻り先は、今の世代で期限内の再開の cookie からだけ取る。外部の URL は使わない", () => {
    const at = now();
    const resume = resumeFrom({ returnTo: "/accounts/new", gen: "gen-A", expiresAt: at + 100 }, at);
    expect(resumeReturnTo(resume, "gen-A", at)).toBe("/accounts/new");
    expect(resumeReturnTo(resume, "gen-B", at)).toBeNull();
    expect(resumeReturnTo(resume, null, at)).toBeNull();
    expect(resumeReturnTo(resume, "gen-A", at + 101)).toBeNull();
    expect(resumeReturnTo(pending("gen-A"), "gen-A", at)).toBeNull();
    expect(resumeReturnTo(null, "gen-A", at)).toBeNull();
    expect(resumeReturnTo({ ...resume, returnTo: "https://attacker.example/" }, "gen-A", at)).toBe("/");
  });

  test("ログインが設定する世代: 毎回新しい値。Path=/; HttpOnly; SameSite=Lax で Max-Age なし (http では Secure なし)", () => {
    const first = newGenerationCookie();
    const second = newGenerationCookie();
    expect(first).toMatch(/^ratcap_auth_gen=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax$/);
    expect(first).not.toContain("Max-Age");
    expect(first).not.toBe(second);
  });

  test("世代の cookie の削除 (logout・切替)", () => {
    expect(clearGenerationCookie()).toBe("ratcap_auth_gen=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  });

  test("oauth/start は、そのときの世代を PendingOAuth に封印する (なければ空)。世代を書き換えない", () => {
    const base = { v: 1 as const, state: "s", codeVerifier: "v", returnTo: "/", expiresAt: now() + 300 };
    expect(pendingWithGeneration(request("/auth/oauth/start", cookieHeader(["gen-A"])), base).gen).toBe("gen-A");
    expect(pendingWithGeneration(request("/auth/oauth/start", null), base).gen).toBe("");
    expect(pendingWithGeneration(request("/auth/oauth/start", cookieHeader(["gen-A", "gen-B"])), base).gen).toBe("");
    expect(currentGeneration(request("/", cookieHeader(["gen-A"])))).toBe("gen-A");
  });
});
