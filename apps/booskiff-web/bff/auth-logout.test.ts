import "./test-setup.ts";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { AppSession } from "@shuttlepub/auth-bun";
import { performRealLogout } from "./auth-real.ts";
import { handleAuthRequest, type RealAuthConfig } from "./routes.ts";
import { createTestSessionAdapter } from "./session-test-adapter.ts";
import { TEST_COOKIE_SECRET_BASE64 } from "./test-setup.ts";

// Kratos スタブ (実 Kratos と同じ振る舞い): logout/browser は session cookie があるときだけ flow を返し、
// logout は cookie が付いているときだけ session を失効させる (cookie なしの 303 は何も失効させない)。
// 応答の logout_url は、わざと別のサーバー (evil) を指す。
type Call = { path: string; cookie: string | null };
let kratosCalls: Call[] = [];
let evilCalls: Call[] = [];
let hydraCalls: string[] = [];
let sessionLive = true;
let flowStatus = 200;
let logoutRevokes = true;
let whoamiOverride: number | null = null;
let hang = false;

const evil = Bun.serve({
  port: 0,
  fetch(req) {
    evilCalls.push({ path: new URL(req.url).pathname, cookie: req.headers.get("cookie") });
    return new Response(null, { status: 303 });
  },
});
const hydra = Bun.serve({
  port: 0,
  fetch(req) {
    hydraCalls.push(new URL(req.url).pathname);
    return new Response("{}");
  },
});
const kratos = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const cookie = req.headers.get("cookie");
    kratosCalls.push({ path: url.pathname, cookie });
    if (hang) await new Promise(() => {});
    const authenticated = sessionLive && (cookie ?? "").includes("ory_kratos_session=live");
    if (url.pathname === "/self-service/logout/browser") {
      if (flowStatus !== 200) return new Response(null, { status: flowStatus });
      if (!authenticated) return new Response(null, { status: 401 });
      return Response.json({
        logout_url: `${evil.url.origin}/self-service/logout?token=tok-1`,
        logout_token: "tok-1",
      }, { headers: { "Set-Cookie": "ory_kratos_csrf_token_x=c2; Path=/" } });
    }
    if (url.pathname === "/self-service/logout" && url.searchParams.get("token") === "tok-1") {
      if (authenticated && logoutRevokes) sessionLive = false;
      return new Response(null, { status: 303, headers: { "Set-Cookie": "ory_kratos_session=; Path=/; Max-Age=0" } });
    }
    if (url.pathname === "/sessions/whoami") {
      if (whoamiOverride !== null) return new Response(null, { status: whoamiOverride });
      return authenticated ? Response.json({ id: "s" }) : new Response(null, { status: 401 });
    }
    return new Response(null, { status: 404 });
  },
});
afterAll(() => {
  kratos.stop(true);
  evil.stop(true);
  hydra.stop(true);
});
beforeEach(() => {
  kratosCalls = [];
  evilCalls = [];
  hydraCalls = [];
  sessionLive = true;
  flowStatus = 200;
  logoutRevokes = true;
  whoamiOverride = null;
  hang = false;
});

const config: RealAuthConfig = {
  kind: "real", kratosPublicUrl: kratos.url.origin, hydraPublicUrl: hydra.url.origin, hydraClientId: "client",
  hydraClientSecret: "secret", hydraRedirectUri: "http://localhost:3000/auth/callback",
  hydraScopes: "openid offline_access", hydraAudience: "account", oauthStateTtlSeconds: 300,
};
const adapter = createTestSessionAdapter({
  cookieSecretBase64: TEST_COOKIE_SECRET_BASE64, sessionCookieName: "booskiff_session",
  isSecureOrigin: false, hydraPublicUrl: hydra.url.origin, hydraClientId: "client", hydraClientSecret: "secret", refreshSkewSeconds: 60,
});
const deps = { adapter, mode: config };

const appSession: AppSession = {
  v: 1, sub: "alice", email: "alice@example.test", accessToken: "access-1", refreshToken: "refresh-1",
  tokenType: "Bearer", scope: "openid", expiresAt: Math.floor(Date.now() / 1000) + 3600,
};

async function logoutRequest(cookies: string[]): Promise<Request> {
  const appCookie = (await adapter.sealSessionCookie(appSession)).split(";")[0]!;
  return new Request("http://localhost:3000/auth/logout", {
    method: "POST",
    headers: { Origin: "http://localhost:3000", cookie: [appCookie, ...cookies].join("; ") },
  });
}

const cleared = (response: Response | null, name: string): boolean =>
  (response?.headers.getSetCookie() ?? []).some((value) => value.startsWith(`${name}=;`) && value.includes("Max-Age=0"));

describe("POST /auth/logout (real) — Kratos の失効に成功したとき", () => {
  test("whoami が 401 になるまで検証して 200 {loggedOut:true}。BFF の session を消し、Hydra の token を revoke する", async () => {
    const response = await handleAuthRequest(await logoutRequest(["ory_kratos_session=live", "ory_kratos_csrf_token_x=c1"]), deps);

    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({ loggedOut: true });
    expect(sessionLive).toBe(false);
    expect(cleared(response, "booskiff_session")).toBe(true);
    expect(cleared(response, "ory_kratos_session")).toBe(true);
    expect(kratosCalls.map((call) => call.path)).toEqual(["/self-service/logout/browser", "/self-service/logout", "/sessions/whoami"]);
    // Hydra の revoke は access と refresh の 2 本。
    expect(hydraCalls).toEqual(["/oauth2/revoke", "/oauth2/revoke"]);
  });

  test("2 本目 (logout) にも session cookie を付ける (付けないと Kratos は何も失効させない)", async () => {
    await handleAuthRequest(await logoutRequest(["ory_kratos_session=live"]), deps);

    const logout = kratosCalls.find((call) => call.path === "/self-service/logout");
    expect(logout?.cookie).toContain("ory_kratos_session=live");
  });

  test("cookie は設定済みの Kratos URL にだけ送る: 応答の logout_url が別のサーバーを指しても、そこへは何も送らない", async () => {
    await handleAuthRequest(await logoutRequest(["ory_kratos_session=live", "ory_kratos_csrf_token_x=c1"]), deps);

    expect(evilCalls).toEqual([]);
    for (const call of kratosCalls) expect(call.cookie ?? "").not.toContain("booskiff_session");
  });

  test("Kratos の session cookie がない: Kratos を呼ばずに 200。BFF の session は消す", async () => {
    const response = await handleAuthRequest(await logoutRequest([]), deps);

    expect(response?.status).toBe(200);
    expect(kratosCalls).toEqual([]);
    expect(cleared(response, "booskiff_session")).toBe(true);
  });

  test("Kratos の session がすでに無効 (flow が 401): 200。BFF の session は消す", async () => {
    sessionLive = false;
    const response = await handleAuthRequest(await logoutRequest(["ory_kratos_session=live"]), deps);

    expect(response?.status).toBe(200);
    expect(cleared(response, "booskiff_session")).toBe(true);
    expect(kratosCalls.map((call) => call.path)).toEqual(["/self-service/logout/browser"]);
  });
});

describe("POST /auth/logout (real) — Kratos の失効に失敗したとき成功として扱わない", () => {
  type Failure = { name: string; arrange: () => void; paths: string[] };
  const failures: Failure[] = [
    { name: "flow の取得が 500", arrange: () => { flowStatus = 500; }, paths: ["/self-service/logout/browser"] },
    {
      name: "logout が 303 を返すだけで session を失効させない (whoami が 200 のまま)",
      arrange: () => { logoutRevokes = false; },
      paths: ["/self-service/logout/browser", "/self-service/logout", "/sessions/whoami"],
    },
    {
      name: "whoami が 401 ではなく 503",
      arrange: () => { whoamiOverride = 503; },
      paths: ["/self-service/logout/browser", "/self-service/logout", "/sessions/whoami"],
    },
  ];

  test.each(failures)("$name: 502 {loggedOut:false}。BFF の session は消さず、Hydra の revoke もしない", async ({ arrange, paths }) => {
    arrange();
    const response = await handleAuthRequest(await logoutRequest(["ory_kratos_session=live"]), deps);

    expect(response?.status).toBe(502);
    expect(await response?.json()).toEqual({ error: "Logout failed", loggedOut: false });
    expect(response?.headers.getSetCookie()).toEqual([]);
    expect(hydraCalls).toEqual([]);
    expect(kratosCalls.map((call) => call.path)).toEqual(paths);
    expect(evilCalls).toEqual([]);
  });

  test("Kratos に届かない: 502。BFF の session は消さない", async () => {
    const unreachable: RealAuthConfig = { ...config, kratosPublicUrl: "http://127.0.0.1:1" };
    const response = await handleAuthRequest(await logoutRequest(["ory_kratos_session=live"]), { adapter, mode: unreachable });

    expect(response?.status).toBe(502);
    expect(response?.headers.getSetCookie()).toEqual([]);
    expect(hydraCalls).toEqual([]);
  });

  test("Kratos が応答しない: 打ち切り時間のあとで失敗する (ログアウトが固まらない)", async () => {
    hang = true;
    const result = await performRealLogout(await logoutRequest(["ory_kratos_session=live"]), config, appSession, { timeoutMs: 100, warn: () => {} });

    expect(result).toEqual({ ok: false });
    expect(hydraCalls).toEqual([]);
  });

  test("失敗のあとの再試行: 失効できたら成功する (冪等)", async () => {
    whoamiOverride = 503;
    expect((await handleAuthRequest(await logoutRequest(["ory_kratos_session=live"]), deps))?.status).toBe(502);
    whoamiOverride = null;
    const retry = await handleAuthRequest(await logoutRequest(["ory_kratos_session=live"]), deps);

    expect(retry?.status).toBe(200);
    expect(cleared(retry, "booskiff_session")).toBe(true);
  });

  test("警告ログには cookie の値・token を含めない", async () => {
    const warnings: string[] = [];
    flowStatus = 500;
    await performRealLogout(await logoutRequest(["ory_kratos_session=live"]), config, appSession, { warn: (message) => warnings.push(message) });

    expect(warnings).toEqual(["kratos logout failed: stage=flow status=500"]);
  });
});
