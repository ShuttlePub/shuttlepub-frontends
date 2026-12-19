// ============================================================
// RE-04 (U8) Kratos の logout (切替 = require-kratos と通常の /auth/logout = best-effort で同じ実装): B-L1〜B-L4、SW-F2 の 2 層目、B-G4 の logout
// 偽の Kratos は実 Kratos (v1.3.1) の振る舞いをまねる: cookie を付けない logout は 303 で失効しない。成否は 303 では分からない。
// ============================================================

import { describe, expect, test } from "bun:test";
import type { AppSession } from "@shuttlepub/auth-bun";
import { logoutKratos, performLogout, type LogoutDeps, type LogoutMode } from "./logout.ts";

const K = "http://kratos.test";
const HYDRA = "http://hydra.test";
const EVIL = "https://evil.example";
const SESSION_VALUE = "SESSION_SECRET_VALUE";
const TOKEN = "LOGOUT_TOKEN_SECRET";
const CSRF = "csrf_token_x=CSRF_SECRET_VALUE";
const FLOW_URL = `${K}/self-service/logout/browser`;
const LOGOUT_URL = `${K}/self-service/logout?token=${TOKEN}`;
const WHOAMI_URL = `${K}/sessions/whoami`;

type Req = { readonly url: string; readonly method: string; readonly cookie: string; readonly redirect: string | undefined; readonly accept: string | undefined; readonly body: string | undefined };
type Step = (request: Req, init: RequestInit | undefined) => Response | Promise<Response> | "default";

type Fake = {
  readonly kratos: Req[];
  readonly hydra: Req[];
  readonly warnings: string[];
  readonly deps: LogoutDeps;
  /** 偽の Kratos が今も有効と考えている session の値 */
  readonly alive: Set<string>;
};

function hang(init: RequestInit | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });
}

function hasCookie(cookie: string, pair: string): boolean {
  return cookie.split(";").some((part) => part.trim() === pair);
}

function fake(steps: { readonly flow?: Step; readonly logout?: Step; readonly whoami?: Step } = {}, options: { readonly timeoutMs?: number } = {}): Fake {
  const kratos: Req[] = [];
  const hydra: Req[] = [];
  const warnings: string[] = [];
  const alive = new Set([SESSION_VALUE]);
  const session: AppSession = { v: 1, accessToken: "AT", refreshToken: "RT", tokenType: "Bearer", scope: "openid", expiresAt: 4_000_000_000 };
  const fetchFn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const request: Req = {
      url: String(input),
      method: init?.method ?? "GET",
      cookie: headers["Cookie"] ?? "",
      redirect: init?.redirect,
      accept: headers["Accept"],
      body: typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : undefined,
    };
    if (request.url.startsWith(HYDRA)) {
      hydra.push(request);
      return new Response("{}", { status: 200 });
    }
    kratos.push(request);
    const valid = hasCookie(request.cookie, `ory_kratos_session=${SESSION_VALUE}`) && alive.has(SESSION_VALUE);
    let step: Step | undefined;
    let fallback: () => Response;
    if (request.url === FLOW_URL) {
      step = steps.flow;
      fallback = () => (valid
        ? new Response(JSON.stringify({ logout_url: `${EVIL}/self-service/logout?token=${TOKEN}`, logout_token: TOKEN }), { status: 200, headers: { "Content-Type": "application/json", "Set-Cookie": `${CSRF}; Path=/; HttpOnly` } })
        : new Response("{}", { status: 401 }));
    } else if (request.url.startsWith(`${K}/self-service/logout?`)) {
      step = steps.logout;
      fallback = () => {
        // 実 Kratos: session と flow が設定した CSRF の cookie の両方を付けたときだけ失効する。付けなくても 303 を返す
        const ok = valid && hasCookie(request.cookie, CSRF) && request.url === LOGOUT_URL;
        if (ok) alive.delete(SESSION_VALUE);
        return new Response(null, { status: 303, headers: ok ? { Location: "/", "Set-Cookie": "ory_kratos_session=; Path=/; Max-Age=0; HttpOnly" } : { Location: "https://www.ory.sh/kratos/docs/fallback/error" } });
      };
    } else if (request.url === WHOAMI_URL) {
      step = steps.whoami;
      fallback = () => (valid ? new Response(JSON.stringify({ identity: { id: "A" } }), { status: 200 }) : new Response("{}", { status: 401 }));
    } else {
      return new Response("unexpected", { status: 500 });
    }
    const answered = step === undefined ? "default" : step(request, init);
    return answered === "default" ? fallback() : answered;
  };
  const deps: LogoutDeps = {
    kratosPublicUrl: `${K}/`,
    hydra: { publicUrl: HYDRA, clientId: "client", clientSecret: "secret" },
    fetch: fetchFn,
    getSession: async () => session,
    timeoutMs: options.timeoutMs ?? 2000,
    warn: (message) => warnings.push(message),
  };
  return { kratos, hydra, warnings, deps, alive };
}

function browser(cookies: string[]): Request {
  return new Request("http://app.test/auth/logout", { method: "POST", headers: { cookie: cookies.join("; ") } });
}

const NORMAL_COOKIES = ["ratcap_session=APP_SESSION", `ory_kratos_session=${SESSION_VALUE}`, "ory_kratos_continuity=CONT", "ratcap_auth_gen=GEN", "ratcap_oauth=PEND", "other=value"];
const MODES: readonly LogoutMode[] = ["require-kratos", "best-effort"];

const CLEARS = [
  "ratcap_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
  "ratcap_auth_gen=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
  "ratcap_oauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
];

describe("B-L1 成功 (両方のモード)", () => {
  for (const mode of MODES) {
    test(`${mode}: 要求は flow → logout → whoami の 3 回。logout_url の origin には要求せず、cookie は許可したものだけ。偽の session は失効し ok:true`, async () => {
      const { kratos, hydra, deps, alive, warnings } = fake();
      const result = await performLogout(browser(NORMAL_COOKIES), mode, deps);
      expect(result.ok).toBe(true);
      expect(kratos.map((request) => request.url)).toEqual([FLOW_URL, LOGOUT_URL, WHOAMI_URL]);
      expect(kratos.every((request) => request.url.startsWith(K))).toBe(true);
      expect(kratos.every((request) => !request.url.startsWith(EVIL))).toBe(true);
      expect(kratos.every((request) => request.redirect === "manual")).toBe(true);
      const [flow, logout, whoami] = kratos as [Req, Req, Req];
      // flow・logout の Cookie: ory_kratos* と、flow の応答が設定した CSRF だけ (アプリの cookie は Kratos に送らない)
      expect(flow.cookie).toBe(`ory_kratos_session=${SESSION_VALUE}; ory_kratos_continuity=CONT`);
      expect(flow.accept).toBe("application/json");
      expect(logout.cookie.split("; ").sort()).toEqual([`ory_kratos_session=${SESSION_VALUE}`, "ory_kratos_continuity=CONT", CSRF].sort());
      for (const request of [flow, logout, whoami]) expect(request.cookie).not.toContain("ratcap_");
      // whoami: 元の session cookie だけ (CSRF も ory_kratos_continuity も付けない)
      expect(whoami.cookie).toBe(`ory_kratos_session=${SESSION_VALUE}`);
      expect(whoami.accept).toBe("application/json");
      expect(alive.has(SESSION_VALUE)).toBe(false);
      expect(warnings).toEqual([]);
      expect(hydra.map((request) => request.url)).toEqual([`${HYDRA}/oauth2/revoke`, `${HYDRA}/oauth2/revoke`]);
      if (result.ok) {
        // Kratos が設定した ory_kratos* だけをブラウザへ返す (csrf_token_* は返さない)。session・世代・PendingOAuth の削除
        expect(result.setCookies).toEqual([...CLEARS, "ory_kratos_session=; Path=/; Max-Age=0; HttpOnly"]);
        expect(result.setCookies.join("\n")).not.toContain("csrf_token");
      }
    });
  }
});

describe("B-L2 cookie の数", () => {
  test("ory_kratos_session が 0 個: Kratos を呼ばずに ok:true (通常のログアウトは局所の削除をする)", async () => {
    const { kratos, deps, warnings } = fake();
    expect(await logoutKratos(browser(["ratcap_session=x"]), deps)).toEqual({ ok: true, setCookies: [] });
    expect(kratos).toHaveLength(0);
    expect(warnings).toEqual([]);
    const best = await performLogout(new Request("http://app.test/auth/logout", { method: "POST" }), "best-effort", deps);
    expect(best).toEqual({ ok: true, setCookies: CLEARS });
    const required = await performLogout(new Request("http://app.test/auth/logout", { method: "POST" }), "require-kratos", deps);
    expect(required).toEqual({ ok: true, setCookies: CLEARS });
    expect(kratos).toHaveLength(0);
  });

  test("2 個以上: Kratos を呼ばずに失敗 (require-kratos は何も変えない)。警告は duplicate-cookie の 1 件", async () => {
    const { kratos, deps, warnings } = fake();
    const duplicate = browser([`ory_kratos_session=${SESSION_VALUE}`, "ory_kratos_session=OTHER", "ratcap_session=x"]);
    expect(await performLogout(duplicate, "require-kratos", deps)).toEqual({ ok: false });
    expect(kratos).toHaveLength(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("duplicate-cookie");
  });
});

describe("B-L3 flow が 401", () => {
  test("後続の要求は 0 回で ok:true (すでに無効)", async () => {
    const { kratos, deps, alive } = fake();
    alive.clear();
    const result = await performLogout(browser(NORMAL_COOKIES), "require-kratos", deps);
    expect(result.ok).toBe(true);
    expect(kratos.map((request) => request.url)).toEqual([FLOW_URL]);
  });
});

type Failure = { readonly name: string; readonly stage: string; readonly steps: { readonly flow?: Step; readonly logout?: Step; readonly whoami?: Step }; readonly cookies?: string[]; readonly requests: number };

const FAILURES: readonly Failure[] = [
  { name: "flow が 5xx", stage: "flow", steps: { flow: () => new Response("{}", { status: 503 }) }, requests: 1 },
  { name: "flow が 3xx", stage: "flow", steps: { flow: () => new Response(null, { status: 303, headers: { Location: `${EVIL}/x` } }) }, requests: 1 },
  { name: "flow の logout_token がない", stage: "flow", steps: { flow: () => Response.json({ logout_url: `${K}/self-service/logout?token=x` }) }, requests: 1 },
  { name: "flow の logout_token が空", stage: "flow", steps: { flow: () => Response.json({ logout_token: "" }) }, requests: 1 },
  { name: "flow が JSON でない", stage: "flow", steps: { flow: () => new Response("<html>", { status: 200 }) }, requests: 1 },
  {
    name: "flow の通信の失敗",
    stage: "flow",
    steps: {
      flow: () => {
        throw new Error("connection refused");
      },
    },
    requests: 1,
  },
  { name: "flow のタイムアウト", stage: "flow", steps: { flow: (_request, init) => hang(init) }, requests: 1 },
  {
    name: "logout の通信の失敗",
    stage: "logout",
    steps: {
      logout: () => {
        throw new Error("connection reset");
      },
    },
    requests: 2,
  },
  { name: "logout のタイムアウト", stage: "logout", steps: { logout: (_request, init) => hang(init) }, requests: 2 },
  {
    name: "元の session が有効なまま (logout は 303 と削除の Set-Cookie を返すが、元の cookie の whoami は 200)",
    stage: "verify",
    steps: { logout: () => new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": "ory_kratos_session=; Path=/; Max-Age=0" } }) },
    requests: 3,
  },
  {
    name: "whoami が 3xx (追わず失敗。転送先は 401 を返すが、要求しない)",
    stage: "verify",
    steps: { whoami: () => new Response(null, { status: 302, headers: { Location: `${K}/sessions/gone` } }) },
    requests: 3,
  },
  { name: "whoami が 5xx", stage: "verify", steps: { whoami: () => new Response("{}", { status: 503 }) }, requests: 3 },
  { name: "whoami が 403", stage: "verify", steps: { whoami: () => new Response("{}", { status: 403 }) }, requests: 3 },
  {
    name: "whoami の通信の失敗",
    stage: "verify",
    steps: {
      whoami: () => {
        throw new Error("connection refused");
      },
    },
    requests: 3,
  },
  { name: "whoami のタイムアウト", stage: "verify", steps: { whoami: (_request, init) => hang(init) }, requests: 3 },
  {
    name: "元の cookie を取れない (ory_kratos_session の値が空。flow と logout が成功を返しても whoami を呼ばず失敗)",
    stage: "verify",
    steps: { flow: () => Response.json({ logout_token: TOKEN }), logout: () => new Response(null, { status: 303 }) },
    cookies: ["ratcap_session=APP_SESSION", "ory_kratos_session=", "ratcap_auth_gen=GEN", "ratcap_oauth=PEND"],
    requests: 2,
  },
];

describe("B-L4 失敗の段 (同じ実装を両方のモードで使う)", () => {
  for (const failure of FAILURES) {
    test(failure.name, async () => {
      for (const mode of MODES) {
        const { kratos, hydra, warnings, deps } = fake(failure.steps, { timeoutMs: 40 });
        const result = await performLogout(browser(failure.cookies ?? NORMAL_COOKIES), mode, deps);
        expect(kratos, `${mode} requests`).toHaveLength(failure.requests);
        expect(kratos.some((request) => request.url.startsWith(EVIL)), mode).toBe(false);
        // 警告ログは 1 件で、段の名前を含む。cookie の値・token・本文は含まない
        expect(warnings, mode).toHaveLength(1);
        expect(warnings[0], mode).toContain(`stage=${failure.stage}`);
        for (const secret of [SESSION_VALUE, TOKEN, "CSRF_SECRET_VALUE", "APP_SESSION", "connection"]) expect(warnings[0], mode).not.toContain(secret);
        if (mode === "require-kratos") {
          // 切替: Kratos 由来のものを含め Set-Cookie は 0 件。Hydra の失効もしない
          expect(result, mode).toEqual({ ok: false });
          expect(hydra, mode).toHaveLength(0);
        } else {
          // 通常のログアウト: Kratos が失敗しても、局所の削除と Hydra の失効の試行は続ける (応答は 200 {loggedOut:true} のまま)
          expect(result.ok, mode).toBe(true);
          if (result.ok) expect(result.setCookies.slice(0, 3), mode).toEqual(CLEARS);
          expect(hydra, mode).toHaveLength(2);
        }
      }
    });
  }

  test("通常のログアウトは、Kratos の失敗でも Kratos が設定した ory_kratos* の Set-Cookie を中継する (成否にかかわらず)", async () => {
    const { deps } = fake({ logout: () => new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": "ory_kratos_session=; Path=/; Max-Age=0" } }) });
    const result = await performLogout(browser(NORMAL_COOKIES), "best-effort", deps);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.setCookies).toContain("ory_kratos_session=; Path=/; Max-Age=0");
  });

  test("session が読めない・Hydra の失効が失敗しても、通常のログアウトは局所の削除を返す (best effort)", async () => {
    const { deps } = fake();
    const failing: LogoutDeps = { ...deps, getSession: async () => { throw new Error("no key"); } };
    const result = await performLogout(browser(NORMAL_COOKIES), "best-effort", failing);
    expect(result.ok).toBe(true);
    const revokeFails: LogoutDeps = {
      ...deps,
      fetch: async (input, init) => {
        if (String(input).startsWith(HYDRA)) throw new Error("hydra down");
        return deps.fetch!(input, init);
      },
    };
    expect((await performLogout(browser(NORMAL_COOKIES), "best-effort", revokeFails)).ok).toBe(true);
  });
});

describe("B-G4 logout と切替は、世代・session・PendingOAuth を消す", () => {
  for (const mode of MODES) {
    test(`${mode}: 成功したとき ratcap_session・ratcap_auth_gen・ratcap_oauth の削除と、Kratos の ory_kratos_session の削除を返す`, async () => {
      const { deps } = fake();
      const result = await performLogout(browser(NORMAL_COOKIES), mode, deps);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const names = result.setCookies.map((cookie) => cookie.split("=")[0]);
      expect(names).toEqual(["ratcap_session", "ratcap_auth_gen", "ratcap_oauth", "ory_kratos_session"]);
      expect(result.setCookies.every((cookie) => cookie.includes("Max-Age=0"))).toBe(true);
    });
  }
});
