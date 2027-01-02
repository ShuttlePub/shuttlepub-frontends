import { readFileSync } from "node:fs";
import { isAdminPagePath, isKnownPath, renderPage } from "./dist/server.js";
import {
  base64UrlEncode,
  clearCookieHeader,
  createConsentHandler,
  createMockSessionAdapter,
  createSessionAdapter,
  csrfCheck,
  encodeMockCookie,
  getMockSession,
  pkceChallenge,
  randomBase64Url,
  safeReturnTo,
  sealCookie,
  setCookieHeader,
  setOAuthCookie,
  getOAuthState,
  unsealCookie,
  type MockSession,
  type SessionAdapter,
} from "@shuttlepub/auth-bun";
import { createYogaHandler } from "./bff/server.ts";
import { createMockEmumetClient } from "./bff/emumet/mock.ts";
import { REGISTRATION_GATE_SCENARIOS, isRegistrationGateScenario } from "./bff/emumet/registration-gate-scenarios.ts";
import { isLinksScenario } from "./bff/emumet/profile-links-scenarios.ts";
import { createRealEmumetClient } from "./bff/emumet/real.ts";
import { createLinkConsentMock, isLinkConsentScenario } from "./bff/emumet/link-consent-mock.ts";
import { resolveInstanceHost } from "./bff/profile-identity-resolvers.ts";
import { createAdminSsrClient, createSsrHandler, type SsrCaller } from "./bff/admin-ssr.ts";
import {
  currentGeneration,
  getCurrentSession,
  handleCallback,
  handleSessionRequest,
  pendingWithGeneration,
  realCallbackDeps,
  realSessionRequestDeps,
  withGeneration,
} from "./bff/auth-generation.ts";
import { logoutKratos, performLogout, type LogoutDeps } from "./bff/logout.ts";
import { handleLogin, type LoginDeps } from "./bff/auth-login.ts";
import { resumeReturnTo } from "./bff/oauth-resume.ts";
import { handleRegistration, type RegistrationDeps } from "./bff/auth-registration.ts";
import { handlePasskey } from "./bff/auth-passkey.ts";
import { handleAssurance } from "./bff/assurance.ts";
import { appAccessOf } from "./bff/app-access.ts";
import { clientSource, trustedProxies } from "./bff/client-source.ts";
import { createAuthMock } from "./bff/emumet/auth-mock.ts";
import { parseAuthScenario } from "./bff/emumet/auth-scenarios.ts";

// ============================================================
// Configuration
// ============================================================

const USE_MOCK = process.env.USE_MOCK !== "false"; // default: mock mode
const APP_ORIGIN = process.env.APP_ORIGIN || "http://localhost:3000";

// External service URLs (real mode only)
const KRATOS_PUBLIC_URL = process.env.KRATOS_PUBLIC_URL || "http://localhost:4433";
const HYDRA_PUBLIC_URL = process.env.HYDRA_PUBLIC_URL || "http://localhost:4444";
const EMUMET_API_URL = process.env.EMUMET_API_URL || "http://localhost:8080";
// Emumet の内部 listener (認証メールの permit)。secret は値か、値を書いたファイルで渡す
const EMUMET_INTERNAL_URL = process.env.EMUMET_INTERNAL_URL || "http://127.0.0.1:8082";
const EMUMET_INTERNAL_SECRET = process.env.EMUMET_INTERNAL_SECRET
  || (process.env.EMUMET_INTERNAL_SECRET_FILE ? readFileSync(process.env.EMUMET_INTERNAL_SECRET_FILE, "utf8").trim() : "");

// 認証メールの差出人 (ログインの画面に出すだけ。Emumet の REGISTRATION_EMAIL_FROM と同じ値にする)。未設定なら差出人の行は出さない
const AUTH_MAIL_FROM_ADDRESS = process.env.AUTH_MAIL_FROM_ADDRESS?.trim() || undefined;

// Hydra OAuth2 client config
const HYDRA_CLIENT_ID = process.env.HYDRA_CLIENT_ID || "ratcap-bff";
const HYDRA_CLIENT_SECRET = process.env.HYDRA_CLIENT_SECRET || "dev-secret";
const HYDRA_REDIRECT_URI = process.env.HYDRA_REDIRECT_URI || `${APP_ORIGIN}/auth/callback`;
const HYDRA_SCOPES = process.env.HYDRA_SCOPES || "openid offline_access email";
const HYDRA_AUDIENCE = process.env.HYDRA_AUDIENCE || "account";

// Cookie config
const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || "ratcap_session";
const OAUTH_COOKIE_NAME = process.env.OAUTH_COOKIE_NAME || "ratcap_oauth";
const COOKIE_SECRET_BASE64 = process.env.COOKIE_SECRET_BASE64; // 32-byte key, base64-encoded

// Timing config
const OAUTH_STATE_TTL_SECONDS = Number(process.env.OAUTH_STATE_TTL_SECONDS) || 300; // 5 min
const SESSION_REFRESH_SKEW_SECONDS = Number(process.env.SESSION_REFRESH_SKEW_SECONDS) || 60; // 1 min

// Derived config
const IS_SECURE_ORIGIN = APP_ORIGIN.startsWith("https://");

// ============================================================
// Cookie helpers (mock: base64 JSON, real: AES-GCM)
// ============================================================

function setMockSessionCookie(headers: Headers, data: MockSession): void {
  headers.append("Set-Cookie", setCookieHeader(SESSION_COOKIE_NAME, encodeMockCookie(data)));
}
function clearMockSessionCookie(headers: Headers): void {
  headers.append("Set-Cookie", clearCookieHeader(SESSION_COOKIE_NAME));
}

// ============================================================
// Static files
// ============================================================

const staticFiles: Record<string, { path: string; contentType: string }> = {
  "/app.js": { path: "dist/app.js", contentType: "application/javascript" },
  "/style.css": { path: "dist/style.css", contentType: "text/css" },
  "/theme.js": { path: "node_modules/@shuttlepub/design-tokens/theme.js", contentType: "application/javascript" },
};

function serveStatic(pathname: string): Response | null {
  const entry = staticFiles[pathname];
  if (!entry) return null;
  return new Response(Bun.file(entry.path), {
    headers: { "Content-Type": entry.contentType },
  });
}

// ============================================================
// Mock Auth handlers (BFF /auth/* endpoints)
// ============================================================

const authMock = USE_MOCK ? createAuthMock({ setSession: setMockSessionCookie, mailFrom: AUTH_MAIL_FROM_ADDRESS }) : null;

async function handleMockAuth(req: Request, pathname: string): Promise<Response | null> {
  const method = req.method;

  const login = await authMock!.handle(req, pathname);
  if (login) return login;

  // GET /auth/oauth/start — mock: no-op redirect to return_to (session cookie already set by the code login)
  if (method === "GET" && pathname === "/auth/oauth/start") {
    const url = new URL(req.url);
    return new Response(null, {
      status: 302,
      headers: { Location: safeReturnTo(url.searchParams.get("return_to")) },
    });
  }

  // GET /auth/session — check session cookie, return session info
  if (method === "GET" && pathname === "/auth/session") {
    const session = getMockSession(req);
    if (session) {
      return Response.json({ authenticated: true, username: session.username });
    }
    return Response.json({ authenticated: false }, { status: 401 });
  }

  // POST /auth/logout — clear session cookie
  if (method === "POST" && pathname === "/auth/logout") {
    const csrfReject = csrfCheck(req);
    if (csrfReject) return csrfReject;

    const headers = new Headers({ "Content-Type": "application/json" });
    clearMockSessionCookie(headers);
    return new Response(JSON.stringify({ loggedOut: true }), { status: 200, headers });
  }

  return null;
}

// PKCE と state を封印して Hydra の認可へ送る。`returnTo` は `safeReturnTo` を通った値
async function startOAuth(req: Request, returnTo: string): Promise<Response> {
  const state = randomBase64Url(32);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await pkceChallenge(codeVerifier);

  // Store PKCE state in encrypted cookie
  const pendingOAuth = {
    v: 1 as const,
    state,
    codeVerifier,
    returnTo,
    expiresAt: Math.floor(Date.now() / 1000) + OAUTH_STATE_TTL_SECONDS,
  };

  const headers = new Headers();
  await setOAuthCookie(headers, pendingWithGeneration(req, pendingOAuth));

  // Build Hydra authorize URL
  const authorizeUrl = new URL(`${HYDRA_PUBLIC_URL}/oauth2/auth`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", HYDRA_CLIENT_ID);
  authorizeUrl.searchParams.set("redirect_uri", HYDRA_REDIRECT_URI);
  authorizeUrl.searchParams.set("scope", HYDRA_SCOPES);
  authorizeUrl.searchParams.set("audience", HYDRA_AUDIENCE);
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  // Always re-authenticate through Hydra: its login memory would otherwise sign the previous account back in after a switch
  authorizeUrl.searchParams.set("prompt", "login");

  headers.set("Location", authorizeUrl.toString());
  return new Response(null, { status: 302, headers });
}

// ============================================================
// Real Auth handlers (BFF /auth/* endpoints, Kratos + Hydra)
// ============================================================

async function handleRealAuth(req: Request, pathname: string, peer: string | null): Promise<Response | null> {
  const method = req.method;

  // POST /auth/login/*, GET /auth/login/next — メールのコードのログイン (bff/auth-login.ts)
  const login = await handleLogin(req, pathname, loginDeps);
  if (login) return login;

  // POST /auth/registration/* — メールのコードの新規登録 (bff/auth-registration.ts)
  const registration = await handleRegistration(req, pathname, peer, registrationDeps);
  if (registration) return registration;

  // passkey のログインと設定の追加 (bff/auth-passkey.ts)、GET /auth/assurance (bff/assurance.ts)
  const passkey = (await handlePasskey(req, pathname, passkeyDeps)) ?? (await handleAssurance(req, pathname, passkeyDeps));
  if (passkey) return passkey;

  // GET /auth/oauth/start — PKCE + state → redirect to Hydra authorize
  if (method === "GET" && pathname === "/auth/oauth/start") {
    return startOAuth(req, safeReturnTo(new URL(req.url).searchParams.get("return_to")));
  }

  // GET /auth/oauth/resume — 2 段目の後に、拒まれた認可の戻り先で OAuth を始め直す (bff/oauth-resume.ts)
  if (method === "GET" && pathname === "/auth/oauth/resume") {
    const returnTo = resumeReturnTo(await getOAuthState(req), currentGeneration(req), Math.floor(Date.now() / 1000));
    return startOAuth(req, returnTo ?? "/");
  }

  // GET /auth/callback — exchange code for tokens, issue session cookie (bff/auth-generation.ts)
  if (method === "GET" && pathname === "/auth/callback") {
    return handleCallback(req, realCallbackDeps({
      publicUrl: HYDRA_PUBLIC_URL,
      clientId: HYDRA_CLIENT_ID,
      clientSecret: HYDRA_CLIENT_SECRET,
      redirectUri: HYDRA_REDIRECT_URI,
    }, EMUMET_API_URL));
  }

  // GET /auth/session — check session cookie, return session info (+ lazy refresh) (bff/auth-generation.ts)
  if (method === "GET" && pathname === "/auth/session") {
    return handleSessionRequest(req, realSessionRequestDeps);
  }

  // POST /auth/logout — Kratos logout + best-effort Hydra token revoke + clear session cookies (bff/logout.ts)
  if (method === "POST" && pathname === "/auth/logout") {
    const csrfReject = csrfCheck(req);
    if (csrfReject) return csrfReject;

    const result = await performLogout(req, "best-effort", logoutDeps);
    const headers = new Headers({ "Content-Type": "application/json" });
    for (const sc of result.ok ? result.setCookies : []) headers.append("Set-Cookie", sc);
    return new Response(JSON.stringify({ loggedOut: true }), { status: 200, headers });
  }

  return null;
}

// ============================================================
// SSR
// ============================================================

// 管理画面の範囲 (/admin) では、状態 (200・404)・強制開放中の警告帯の初期 Model を bff/admin-ssr.ts が決める。
// ここは session から呼び出し者を得るだけ (範囲外の要求では呼ばれない)。未ログイン・世代違いは null、
// access token の期限切れは client=null (Emumet を呼ばない)
async function adminSsrCaller(req: Request): Promise<SsrCaller | null> {
  if (USE_MOCK) {
    const session = getMockSession(req);
    return session ? { username: session.username, client: sharedMockEmumetClient ?? createAdminSsrClient(EMUMET_API_URL, session.token) } : null;
  }
  const session = await getCurrentSession(req);
  if (!session) return null;
  const username = session.email || session.sub || "unknown";
  if (session.expiresAt <= Math.floor(Date.now() / 1000)) return { username, client: null };
  return { username, client: createAdminSsrClient(EMUMET_API_URL, session.accessToken) };
}

const serveSSR = createSsrHandler({
  renderPage: (path, adminState) => renderPage(path)(adminState)(),
  isAdminPagePath,
  isKnownPath,
  caller: adminSsrCaller,
});

// ============================================================
// Server
// ============================================================

// ============================================================
// Startup validation
// ============================================================

if (!USE_MOCK) {
  // Validate required env vars for real mode
  const required: [string, string | undefined][] = [
    ["COOKIE_SECRET_BASE64", COOKIE_SECRET_BASE64],
    ["EMUMET_INTERNAL_SECRET (or EMUMET_INTERNAL_SECRET_FILE)", EMUMET_INTERNAL_SECRET],
  ];
  const missing = required.filter(([, v]) => !v).map(([k]) => k);
  if (missing.length > 0) {
    throw new Error(`Real mode requires these environment variables: ${missing.join(", ")}`);
  }
  // Validate COOKIE_SECRET_BASE64 decodes to 32 bytes
  try {
    const raw = Uint8Array.from(atob(COOKIE_SECRET_BASE64!), c => c.charCodeAt(0));
    if (raw.length !== 32) throw new Error("not 32 bytes");
  } catch (err) {
    throw new Error(`COOKIE_SECRET_BASE64 must be a valid base64 string that decodes to exactly 32 bytes: ${err}`);
  }
}

// GraphQL BFF (bff/): SessionAdapter は USE_MOCK に応じて切替。
// Mock: base64 MockSession を解決 + プロセス共有の MockEmumetClient (token 無視)。
// Real: AES-GCM AppSession + Hydra refresh + token から RealEmumetClient を生成。
const sessionAdapter: SessionAdapter<{ accessToken: string }> = USE_MOCK
  ? createMockSessionAdapter(SESSION_COOKIE_NAME, IS_SECURE_ORIGIN)
  : withGeneration(createSessionAdapter({
      cookieSecretBase64: COOKIE_SECRET_BASE64!,
      sessionCookieName: SESSION_COOKIE_NAME,
      isSecureOrigin: IS_SECURE_ORIGIN,
      hydraPublicUrl: HYDRA_PUBLIC_URL,
      hydraClientId: HYDRA_CLIENT_ID,
      hydraClientSecret: HYDRA_CLIENT_SECRET,
      refreshSkewSeconds: SESSION_REFRESH_SKEW_SECONDS,
    }));
const sharedMockEmumetClient = USE_MOCK ? createMockEmumetClient() : null;
const yogaHandler = createYogaHandler(
  sessionAdapter,
  sharedMockEmumetClient
    ? () => sharedMockEmumetClient
    : (token) => createRealEmumetClient({ baseUrl: EMUMET_API_URL }, token),
);
const linkConsentMock = USE_MOCK ? createLinkConsentMock(APP_ORIGIN) : null;
const logoutDeps: LogoutDeps = {
  kratosPublicUrl: KRATOS_PUBLIC_URL,
  hydra: { publicUrl: HYDRA_PUBLIC_URL, clientId: HYDRA_CLIENT_ID, clientSecret: HYDRA_CLIENT_SECRET },
};
const loginDeps: LoginDeps = {
  kratosPublicUrl: KRATOS_PUBLIC_URL,
  emumetApiUrl: EMUMET_API_URL,
  permit: { url: EMUMET_INTERNAL_URL, secret: EMUMET_INTERNAL_SECRET },
  mailFrom: AUTH_MAIL_FROM_ADDRESS,
  // 新しい session を作った要求が持っていた Kratos session を失効させる。失敗しても応答は変えず、返る Set-Cookie は付けない (新しい session を消すため)
  revokeSession: (request) => logoutKratos(request, logoutDeps),
};
const appAccess = (req: Request) => appAccessOf(req, sessionAdapter);
const trusted = trustedProxies(process.env.AUTH_TRUSTED_PROXY_IPS);
const registrationDeps: RegistrationDeps = {
  ...loginDeps,
  turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || undefined,
  clientSource: (request, peer) => clientSource(peer, request.headers.get("x-forwarded-for"), trusted),
};
const passkeyDeps = { ...loginDeps, appAccess };
const consentHandler = createConsentHandler({
  emumetApiUrl: EMUMET_API_URL,
  appOrigin: APP_ORIGIN,
  // 同意画面のナビ・現在のアカウント行 (Kratos whoami) と、acct の @host (EMUMET_PUBLIC_HOST。未設定の real では @username だけ)
  linkConsent: true,
  kratosPublicUrl: KRATOS_PUBLIC_URL,
  instanceHost: resolveInstanceHost(process.env),
  // 「別のアカウントでログイン」: 押した時点のログアウトと引換券 (実モードだけ。mock はログイン画面へ送るだけ)
  ...(USE_MOCK
    ? {}
    : {
        switchAccount: {
          logout: (request: Request) => performLogout(request, "require-kratos", logoutDeps),
          hydraPublicUrl: HYDRA_PUBLIC_URL,
          secure: IS_SECURE_ORIGIN,
          seal: sealCookie,
          unseal: unsealCookie,
        },
      }),
  ...(linkConsentMock ? { fetch: linkConsentMock.fetch, autoReturnDelayMs: null } : {}),
});

function mockConsentReturnPage(url: URL): Response {
  const outcome = url.searchParams.get("error") ?? url.searchParams.get("mode") ?? "";
  const body = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>mock: client</title></head><body data-mock-consent-return="${Bun.escapeHTML(outcome)}">mock client: ${Bun.escapeHTML(outcome)}</body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

Bun.serve({
  async fetch(req, server) {
    const url = new URL(req.url);
    // コードと passkey の経路は Kratos・Emumet を順に呼ぶので、既定の 10 秒では切れる。
    // 登録の送信は送信元・permit・案内・Kratos (作成・送信・照会) を各 5 秒まで順に呼ぶ
    if (url.pathname.startsWith("/auth/registration/")) server.timeout(req, 40);
    else if (url.pathname.startsWith("/auth/login/") || url.pathname.startsWith("/auth/passkey")) server.timeout(req, 30);

    const staticResponse = serveStatic(url.pathname);
    if (staticResponse) return staticResponse;

    // GraphQL BFF endpoint
    if (url.pathname === "/graphql") return yogaHandler(req);

    // Mock 専用: 登録ゲート管理画面のシナリオ切替 (開発・frontend visual の撮影用)。real モードには存在しない
    if (sharedMockEmumetClient && url.pathname === "/__mock/registration-gate/scenario" && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
      const name = typeof body?.name === "string" ? body.name : "";
      if (!isRegistrationGateScenario(name)) return new Response("unknown scenario", { status: 400 });
      sharedMockEmumetClient.registrationGateControl.reset(REGISTRATION_GATE_SCENARIOS[name]);
      return new Response(null, { status: 204 });
    }

    // Mock 専用: 連携管理 (フロー B) の状態と「次の書き込みの障害」の切替 (開発・ frontend visual の撮影用)。real モードには存在しない
    if (sharedMockEmumetClient && url.pathname === "/__mock/links/scenario" && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
      if (!isLinksScenario(body?.name)) return new Response("unknown scenario", { status: 400 });
      sharedMockEmumetClient.profileLinksControl.reset(body.name);
      return new Response(null, { status: 204 });
    }

    // Mock 専用: 連携同意 (フロー A) の fixture と POST の振る舞いの切替 (開発・ frontend visual の撮影用)。real モードには存在しない
    if (linkConsentMock && url.pathname === "/__mock/consent/scenario" && req.method === "POST") {
      const scenario = await req.json().catch(() => null);
      if (!isLinkConsentScenario(scenario)) return new Response("unknown scenario", { status: 400 });
      linkConsentMock.reset(scenario);
      return new Response(null, { status: 204 });
    }
    if (linkConsentMock && url.pathname === "/__mock/consent/return") return mockConsentReturnPage(url);

    // Mock 専用: コードのログインの状態の切替 (開発・ frontend visual の撮影用)。real モードには存在しない
    if (authMock && url.pathname === "/__mock/auth/scenario" && req.method === "POST") {
      const scenario = parseAuthScenario(await req.json().catch(() => null));
      if (scenario === null) return new Response("unknown scenario", { status: 400 });
      authMock.reset(scenario);
      return new Response(null, { status: 204 });
    }

    // Auth endpoints (BFF)
    if (url.pathname.startsWith("/auth/")) {
      const authResponse = USE_MOCK ? await handleMockAuth(req, url.pathname) : await handleRealAuth(req, url.pathname, server.requestIP(req)?.address ?? null);
      if (authResponse) return authResponse;
    }

    if ((url.pathname === "/oauth2/consent" || url.pathname === "/oauth2/consent/link" || url.pathname === "/oauth2/consent/switch") && (!USE_MOCK || linkConsentMock)) {
      return consentHandler(req);
    }

    return serveSSR(req, url);
  },
});

console.log(`Server running at http://localhost:3000 (${USE_MOCK ? "MOCK" : "REAL: Kratos=" + KRATOS_PUBLIC_URL + " Hydra=" + HYDRA_PUBLIC_URL + " Emumet=" + EMUMET_API_URL})`);
