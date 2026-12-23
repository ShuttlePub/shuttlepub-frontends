// L-7 regression: POST /auth/logout of the real booskiff-web BFF (`bun index.ts`, real mode) must end the Kratos
// session, not only the BFF cookie. Run by scripts/e2e-kratos-logout.sh against Kratos v1.3.1 (CI: drive-web-e2e workflow).
// There is deliberately no skip path: without Kratos the suite fails.
import "../../bff/test-setup.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createSessionAdapter, type AppSession } from "@shuttlepub/auth-bun";
import { TEST_COOKIE_SECRET_BASE64 } from "../../bff/test-setup.ts";

const KRATOS_PUBLIC = process.env.KRATOS_PUBLIC_URL ?? "";
const KRATOS_ADMIN = process.env.KRATOS_ADMIN_URL ?? "";
const APP_DIR = new URL("../..", import.meta.url).pathname;

type Bff = { readonly origin: string; readonly stop: () => void };

let hydraRevokes: string[] = [];
let proxyCalls: { path: string; cookie: string | null }[] = [];
let breakLogout = false;
let logoutUrlOrigin: string | null = null;

const hydra = Bun.serve({
  port: 0,
  fetch(req) {
    hydraRevokes.push(new URL(req.url).pathname);
    return new Response("{}");
  },
});

// 設定済みの Kratos URL (BFF の KRATOS_PUBLIC_URL) として BFF に渡すプロキシ。実 Kratos へ素通しし、
// breakLogout のときだけ logout の 2 本目 (/self-service/logout) を 500 にする。
// Kratos が返す logout_url は Kratos 自身の base_url を指す (このプロキシではない)。
const proxy = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    proxyCalls.push({ path: url.pathname, cookie: req.headers.get("cookie") });
    if (breakLogout && url.pathname === "/self-service/logout") return new Response(null, { status: 500 });
    const headers = new Headers(req.headers);
    headers.delete("host");
    const upstream = await fetch(`${KRATOS_PUBLIC}${url.pathname}${url.search}`, {
      method: req.method, headers, body: req.method === "GET" ? undefined : await req.arrayBuffer(), redirect: "manual",
    });
    if (url.pathname === "/self-service/logout/browser" && upstream.status === 200) {
      const body = (await upstream.clone().json()) as { logout_url?: string };
      if (body.logout_url) logoutUrlOrigin = new URL(body.logout_url).origin;
    }
    return new Response(upstream.body, { status: upstream.status, headers: upstream.headers });
  },
});

const adapter = createSessionAdapter({
  cookieSecretBase64: TEST_COOKIE_SECRET_BASE64, sessionCookieName: "booskiff_session", isSecureOrigin: false,
  hydraPublicUrl: hydra.url.origin, hydraClientId: "booskiff-bff", hydraClientSecret: "e2e", refreshSkewSeconds: 60,
});
const appSession: AppSession = {
  v: 1, sub: "e2e", email: "e2e@example.test", accessToken: "access-e2e", refreshToken: "refresh-e2e",
  tokenType: "Bearer", scope: "openid", expiresAt: Math.floor(Date.now() / 1000) + 3600,
};

async function startBff(kratosUrl: string): Promise<Bff> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port;
  probe.stop(true);
  const origin = `http://127.0.0.1:${port}`;
  const child = Bun.spawn(["bun", "index.ts"], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      PORT: String(port), APP_ORIGIN: origin, USE_MOCK: "false", KRATOS_PUBLIC_URL: kratosUrl,
      HYDRA_PUBLIC_URL: hydra.url.origin, HYDRA_CLIENT_ID: "booskiff-bff", HYDRA_CLIENT_SECRET: "e2e",
      COOKIE_SECRET_BASE64: TEST_COOKIE_SECRET_BASE64, SESSION_COOKIE_NAME: "booskiff_session", OAUTH_COOKIE_NAME: "booskiff_oauth",
    },
    stdout: "ignore", stderr: "inherit",
  });
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${origin}/auth/session`);
      return { origin, stop: () => child.kill() };
    } catch {
      await Bun.sleep(100);
    }
  }
  child.kill();
  throw new Error("the booskiff-web BFF did not start");
}

type User = { readonly identityId: string; readonly email: string; readonly password: string };

async function createIdentity(): Promise<User> {
  const email = `logout-${crypto.randomUUID()}@booskiff-e2e.example`;
  const password = `pw-${crypto.randomUUID()}`;
  const response = await fetch(`${KRATOS_ADMIN}/admin/identities`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ schema_id: "default", traits: { email }, credentials: { password: { config: { password } } } }),
  });
  expect(response.status).toBe(201);
  return { identityId: ((await response.json()) as { id: string }).id, email, password };
}

async function activeSessions(identityId: string): Promise<number> {
  const response = await fetch(`${KRATOS_ADMIN}/admin/identities/${identityId}/sessions?active=true`);
  expect(response.status).toBe(200);
  return ((await response.json()) as unknown[]).length;
}

async function whoami(cookie: string): Promise<number> {
  return (await fetch(`${KRATOS_PUBLIC}/sessions/whoami`, { headers: { Cookie: cookie, Accept: "application/json" }, redirect: "manual" })).status;
}

const livePairs = (response: Response): string[] =>
  response.headers.getSetCookie().filter((value) => !/Max-Age=0/i.test(value)).map((value) => value.split(";")[0]!);

const clearedNames = (response: Response): string[] =>
  response.headers.getSetCookie().filter((value) => /Max-Age=0/i.test(value)).map((value) => value.split("=")[0]!);

type Login = { readonly user: User; readonly sessionCookie: string; readonly kratosCookies: string[] };

// BFF の /auth/login で本物の Kratos にログインする (ory_kratos_session を得る)。
async function login(bff: Bff): Promise<Login> {
  const user = await createIdentity();
  const response = await fetch(`${bff.origin}/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: bff.origin },
    body: JSON.stringify({ identifier: user.email, password: user.password }),
  });
  expect(response.status).toBe(200);
  const kratosCookies = livePairs(response);
  const sessionCookie = kratosCookies.find((pair) => pair.startsWith("ory_kratos_session="));
  expect(sessionCookie).toBeTruthy();
  return { user, sessionCookie: sessionCookie!, kratosCookies };
}

async function logout(bff: Bff, kratosCookies: string[]): Promise<Response> {
  const appCookie = (await adapter.sealSessionCookie(appSession)).split(";")[0]!;
  return fetch(`${bff.origin}/auth/logout`, {
    method: "POST", headers: { Origin: bff.origin, Cookie: [...kratosCookies, appCookie].join("; ") }, redirect: "manual",
  });
}

let direct: Bff;
let viaProxy: Bff;

beforeAll(async () => {
  if (KRATOS_PUBLIC === "" || KRATOS_ADMIN === "") throw new Error("KRATOS_PUBLIC_URL and KRATOS_ADMIN_URL are required (run scripts/e2e-kratos-logout.sh)");
  const ready = await fetch(`${KRATOS_PUBLIC}/health/ready`);
  if (ready.status !== 200) throw new Error(`Kratos is not ready: ${ready.status}`);
  direct = await startBff(KRATOS_PUBLIC);
  viaProxy = await startBff(proxy.url.origin);
});
afterAll(() => {
  direct?.stop();
  viaProxy?.stop();
  proxy.stop(true);
  hydra.stop(true);
});

describe("booskiff-web POST /auth/logout against a real Kratos", () => {
  test("LO-1 ログアウトのあと、元の session cookie の whoami は 401、active な session は 0 件", async () => {
    hydraRevokes = [];
    const { user, sessionCookie, kratosCookies } = await login(direct);
    expect(await whoami(sessionCookie)).toBe(200);
    expect(await activeSessions(user.identityId)).toBe(1);

    const response = await logout(direct, kratosCookies);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ loggedOut: true });
    expect(await whoami(sessionCookie), "Kratos itself no longer accepts the original cookie").toBe(401);
    expect(await activeSessions(user.identityId)).toBe(0);
    expect(clearedNames(response)).toEqual(expect.arrayContaining(["booskiff_session", "ory_kratos_session"]));
    expect(hydraRevokes).toEqual(["/oauth2/revoke", "/oauth2/revoke"]);
  });

  test("LO-2 Kratos の失効に失敗: 502 {loggedOut:false}。BFF の session は消さず、Kratos の session は残り、再試行で失効する", async () => {
    hydraRevokes = [];
    proxyCalls = [];
    logoutUrlOrigin = null;
    const { user, sessionCookie, kratosCookies } = await login(direct);
    breakLogout = true;

    const failed = await logout(viaProxy, kratosCookies);

    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: "Logout failed", loggedOut: false });
    expect(failed.headers.getSetCookie()).toEqual([]);
    expect(await whoami(sessionCookie), "the session is still alive, and the response did not claim otherwise").toBe(200);
    expect(await activeSessions(user.identityId)).toBe(1);
    expect(hydraRevokes).toEqual([]);

    // cookie は設定済みの Kratos URL (プロキシ) にだけ送られた。Kratos が返した logout_url (別の origin) を使っていたら、
    // プロキシの 500 を迂回して失効してしまい、上の whoami は 401 になる。
    expect(logoutUrlOrigin as string | null).toBe(new URL(KRATOS_PUBLIC).origin);
    expect(logoutUrlOrigin as string | null).not.toBe(proxy.url.origin);
    const logoutStep = proxyCalls.find((call) => call.path === "/self-service/logout");
    expect(logoutStep?.cookie).toContain(sessionCookie);

    breakLogout = false;
    const retry = await logout(viaProxy, kratosCookies);

    expect(retry.status).toBe(200);
    expect(await whoami(sessionCookie)).toBe(401);
    expect(await activeSessions(user.identityId)).toBe(0);
    expect(clearedNames(retry)).toEqual(expect.arrayContaining(["booskiff_session", "ory_kratos_session"]));
  });

  test("LO-3 Kratos の session がすでにないときのログアウト: 200。BFF の session は消える", async () => {
    const { user, sessionCookie, kratosCookies } = await login(direct);
    expect((await fetch(`${KRATOS_ADMIN}/admin/identities/${user.identityId}/sessions`, { method: "DELETE" })).status).toBe(204);
    expect(await whoami(sessionCookie)).toBe(401);

    const response = await logout(direct, kratosCookies);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ loggedOut: true });
    expect(clearedNames(response)).toContain("booskiff_session");
  });
});
