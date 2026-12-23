// ============================================================
// Real モードの /auth/* フロー (Kratos login + Hydra OAuth2 PKCE)。
// emumet-web/index.ts handleRealAuth と同じワイヤ契約:
// - login: Kratos browser flow (refresh=true) → CSRF node 抽出 →
//   credential POST → ory_kratos_session の Set-Cookie を forward
// - oauth/start: PKCE (S256) + state を暗号化 cookie (PendingOAuth) へ
//   保存し Hydra authorize へ 302
// - callback: state 検証 → token exchange (Basic auth) → AppSession を
//   AES-GCM seal して 302 returnTo
// - logout: Kratos の失効 (session cookie を設定済み Kratos URL へ転送し、whoami が 401 になるまで検証) →
//   Hydra revoke (ベストエフォート)。Kratos の失効に失敗したら成功として扱わない (routes.ts が 502)
// ============================================================

import {
  clearCookieHeader,
  CookieJar,
  csrfCheck,
  getOAuthState,
  kratosSessionCookie,
  OAUTH_COOKIE_NAME,
  pkceChallenge,
  randomBase64Url,
  safeReturnTo,
  setOAuthCookie,
  type AppSession,
  type FetchFn,
  type PendingOAuth,
  type SessionAdapter,
} from "@shuttlepub/auth-bun";
import type { RealAuthConfig } from "./routes.ts";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";

type ParsedLogin =
  | { kind: "invalid-json" }
  | { kind: "missing-fields" }
  | { kind: "ok"; identifier: string; password: string };

async function parseLoginBody(req: Request): Promise<ParsedLogin> {
  let data: { identifier?: unknown; password?: unknown };
  try {
    data = await req.json() as { identifier?: unknown; password?: unknown };
  } catch {
    return { kind: "invalid-json" };
  }
  if (typeof data.identifier !== "string" || typeof data.password !== "string" || !data.identifier.trim() || !data.password) {
    return { kind: "missing-fields" };
  }
  return { kind: "ok", identifier: data.identifier.trim(), password: data.password };
}

export async function realLogin(req: Request, config: RealAuthConfig, adapter: SessionAdapter<AppSession>): Promise<Response> {
  const reject = csrfCheck(req);
  if (reject) return reject;

  const parsed = await parseLoginBody(req);
  if (parsed.kind === "invalid-json") return Response.json({ error: "Invalid JSON" }, { status: 400 });
  if (parsed.kind === "missing-fields") return Response.json({ error: "Email and password are required" }, { status: 400 });

  const jar = new CookieJar();
  jar.mergeBrowserCookies(req);

  try {
    // Step 1: login flow 作成 (refresh=true で既存セッションありでも再認証できる)
    const flowResp = await fetch(`${config.kratosPublicUrl}/self-service/login/browser?refresh=true`, {
      headers: { Accept: "application/json", Cookie: jar.toCookieHeader() },
      redirect: "manual",
    });
    jar.ingest(flowResp);
    if (!flowResp.ok) {
      console.error("Kratos flow creation failed:", flowResp.status, await flowResp.text());
      return Response.json({ error: "Authentication service unavailable" }, { status: 502 });
    }

    const flow = await flowResp.json() as {
      id: string;
      ui?: { nodes?: Array<{ attributes?: { name?: string; value?: string } }> };
    };
    const csrfNode = flow.ui?.nodes?.find((node) => node.attributes?.name === "csrf_token");
    const csrfToken = csrfNode?.attributes?.value ?? "";

    // Step 2: credential 送信
    const submitResp = await fetch(`${config.kratosPublicUrl}/self-service/login?flow=${flow.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: jar.toCookieHeader() },
      body: JSON.stringify({
        method: "password",
        identifier: parsed.identifier,
        password: parsed.password,
        csrf_token: csrfToken,
      }),
      redirect: "manual",
    });
    jar.ingest(submitResp);

    if (submitResp.status === 400 || submitResp.status === 401) {
      const errBody = await submitResp.json() as {
        ui?: { messages?: Array<{ text?: string }> };
        error?: { message?: string };
      };
      const kratosMsg = errBody.ui?.messages?.[0]?.text ?? errBody.error?.message ?? "Invalid email or password";
      return Response.json({ error: kratosMsg }, { status: 401 });
    }
    if (!submitResp.ok) {
      console.error("Kratos login submit failed:", submitResp.status, await submitResp.text());
      return Response.json({ error: "Authentication service error" }, { status: 502 });
    }

    // 成功 — Kratos が jar に ory_kratos_session をセットしている
    const sessionResp = await submitResp.json() as {
      session?: { identity?: { traits?: { email?: string } } };
    };
    const email = sessionResp.session?.identity?.traits?.email ?? parsed.identifier;

    const headers = new Headers({ "Content-Type": "application/json" });
    jar.applyToResponse(headers);
    // XHR は 302 で cross-origin Hydra chain を進められないため、トップレベル遷移用 URL を渡す。
    // return_to=/drive: callback 後の /drive フルロードで発生していた resume DOM 破損 (#19) は
    // #21 で修正済みのため、SPA 経路回避策 (return_to=/login) は解除する。
    return new Response(JSON.stringify({ authenticated: true, username: email, next: "/auth/oauth/start?return_to=/drive" }), { status: 200, headers });
  } catch (err) {
    console.error("Kratos login error:", err);
    return Response.json({ error: "Authentication service unavailable" }, { status: 502 });
  }
}

export async function startRealOAuth(req: Request, config: RealAuthConfig): Promise<Response> {
  const returnTo = safeReturnTo(new URL(req.url).searchParams.get("return_to"));

  const state = randomBase64Url(32);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await pkceChallenge(codeVerifier);

  const pendingOAuth: PendingOAuth = {
    v: 1,
    state,
    codeVerifier,
    returnTo,
    expiresAt: Math.floor(Date.now() / 1000) + config.oauthStateTtlSeconds,
  };

  const headers = new Headers();
  await setOAuthCookie(headers, pendingOAuth);

  const authorizeUrl = new URL(`${config.hydraPublicUrl}/oauth2/auth`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", config.hydraClientId);
  authorizeUrl.searchParams.set("redirect_uri", config.hydraRedirectUri);
  authorizeUrl.searchParams.set("scope", config.hydraScopes);
  authorizeUrl.searchParams.set("audience", config.hydraAudience);
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  // Hydra の remembered login (前ユーザー) ではなく、現在の Kratos identity を毎回再確認させる。
  // これがないと A→logout→B で Hydra が A を skip 承認し、B のつもりのユーザーが A として認証される。
  authorizeUrl.searchParams.set("prompt", "login");

  headers.set("Location", authorizeUrl.toString());
  return new Response(null, { status: 302, headers });
}

function oauthErrorRedirect(error: string): Response {
  const headers = new Headers({ Location: `/login?error=${error}` });
  headers.append("Set-Cookie", clearCookieHeader(OAUTH_COOKIE_NAME));
  return new Response(null, { status: 302, headers });
}

export async function realOAuthCallback(req: Request, config: RealAuthConfig, adapter: SessionAdapter<AppSession>): Promise<Response> {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  if (error) {
    console.error("OAuth2 error:", error, url.searchParams.get("error_description"));
    return oauthErrorRedirect(encodeURIComponent(error));
  }
  if (!code || !state) return oauthErrorRedirect("missing_params");

  const pendingOAuth = await getOAuthState(req);
  if (!pendingOAuth || pendingOAuth.state !== state) return oauthErrorRedirect("invalid_state");
  if (pendingOAuth.expiresAt < Math.floor(Date.now() / 1000)) return oauthErrorRedirect("state_expired");

  try {
    const tokenResp = await fetch(`${config.hydraPublicUrl}/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + btoa(`${config.hydraClientId}:${config.hydraClientSecret}`),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: config.hydraRedirectUri,
        code_verifier: pendingOAuth.codeVerifier,
      }),
    });
    if (!tokenResp.ok) {
      console.error("Token exchange failed:", tokenResp.status, await tokenResp.text());
      return oauthErrorRedirect("token_exchange_failed");
    }

    const tokens = await tokenResp.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope: string;
      token_type: string;
      id_token?: string;
    };

    if (!tokens.id_token) return oauthErrorRedirect("missing_id_token");

    let email: string | undefined;
    let sub: string | undefined;
    if (tokens.id_token) {
      const jwks = createRemoteJWKSet(new URL(`${config.hydraPublicUrl}/.well-known/jwks.json`), { timeoutDuration: 5000 });
      const { payload } = await jwtVerify(tokens.id_token, jwks, {
        issuer: config.hydraPublicUrl,
        audience: config.hydraClientId,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "iat", "exp"],
      });
      sub = payload.sub;
      email = typeof payload.email === "string" ? payload.email : undefined;
    }

    const session: AppSession = {
      v: 1,
      sub,
      email,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      tokenType: "Bearer",
      scope: tokens.scope,
      expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in,
    };

    const headers = new Headers();
    headers.append("Set-Cookie", await adapter.sealSessionCookie(session));
    headers.append("Set-Cookie", clearCookieHeader(OAUTH_COOKIE_NAME));
    headers.set("Location", pendingOAuth.returnTo);
    return new Response(null, { status: 302, headers });
  } catch (err) {
    if (err instanceof errors.JOSEError) {
      console.warn("ID token verification failed", { code: err.code });
      return oauthErrorRedirect("invalid_id_token");
    }
    console.error("Token exchange error:", err);
    return oauthErrorRedirect("token_exchange_error");
  }
}

const KRATOS_TIMEOUT_MS = 3000;

export type LogoutDeps = {
  readonly fetch?: FetchFn;
  /** Kratos の各要求の打ち切り時間 (ms)。 */
  readonly timeoutMs?: number;
  /** 警告ログ。段の名前と状態コードだけを渡す (cookie の値・token・本文は渡さない)。 */
  readonly warn?: (message: string) => void;
};

export type KratosLogoutResult = { readonly ok: boolean; readonly setCookies: readonly string[] };

function sessionCookieCount(req: Request): number {
  const header = req.headers.get("cookie");
  if (header === null) return 0;
  let count = 0;
  for (const part of header.split(";")) {
    if (part.trim().split("=")[0] === "ory_kratos_session") count += 1;
  }
  return count;
}

/**
 * Kratos の session を失効させ、失効したことを Kratos に確かめる。例外は外に出さない。
 * Kratos の `logout_url` は成功しても失敗しても 303 を返すので、状態コードでは成否が分からない。
 * 成否は「元の session cookie だけで whoami を呼び、直接の 401 が返った」ことで判定する (3xx は追わない)。
 * - `ory_kratos_session` がない: Kratos を呼ばずに ok (失効させるログインがない)。同名が複数: Kratos を呼ばずに失敗 (どれが正規か分からず、失効を確かめられない)。
 * - flow の取得が 401: ok (すでに無効)。200 で `logout_token` があれば logout を呼ぶ。それ以外は失敗。
 * - 2 本目の URL は、応答の `logout_url` ではなく、設定済みの Kratos URL と `logout_token` から組み立てる。
 *   session cookie は設定済みの Kratos URL にだけ送り、応答が指す任意の URL へは送らない。
 * 成功時の setCookies は、Kratos が設定した `ory_kratos*` の Set-Cookie。失敗時は空 (何も変えない)。
 */
export async function logoutKratos(req: Request, kratosPublicUrl: string, deps: LogoutDeps = {}): Promise<KratosLogoutResult> {
  const fetchFn: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = deps.timeoutMs ?? KRATOS_TIMEOUT_MS;
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const base = kratosPublicUrl.replace(/\/+$/, "");
  const jar = new CookieJar();
  const collect = (): string[] => {
    const headers = new Headers();
    jar.applyToResponse(headers);
    return headers.getSetCookie();
  };
  const fail = (stage: "duplicate-cookie" | "flow" | "logout" | "verify", status?: number): KratosLogoutResult => {
    warn(`kratos logout failed: stage=${stage}${status === undefined ? "" : ` status=${status}`}`);
    return { ok: false, setCookies: [] };
  };

  const cookies = sessionCookieCount(req);
  if (cookies === 0) return { ok: true, setCookies: [] };
  if (cookies > 1) return fail("duplicate-cookie");

  // ory_kratos_* cookie だけを転送する。login と同じ CookieJar 規則で、同名重複は転送しない
  jar.mergeBrowserCookies(req);

  let flow: Response;
  try {
    flow = await fetchFn(`${base}/self-service/logout/browser`, {
      headers: { Accept: "application/json", Cookie: jar.toCookieHeader() },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return fail("flow");
  }
  jar.ingest(flow);
  if (flow.status === 401) return { ok: true, setCookies: collect() };
  if (flow.status !== 200) return fail("flow", flow.status);
  let token: unknown;
  try {
    token = ((await flow.json()) as { readonly logout_token?: unknown } | null)?.logout_token;
  } catch {
    return fail("flow", flow.status);
  }
  if (typeof token !== "string" || token === "") return fail("flow", flow.status);

  try {
    const logout = await fetchFn(`${base}/self-service/logout?token=${encodeURIComponent(token)}`, {
      headers: { Cookie: jar.toCookieHeader() },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    jar.ingest(logout);
  } catch {
    return fail("logout");
  }

  const original = kratosSessionCookie(req);
  if (original === null) return fail("verify");
  let whoami: Response;
  try {
    whoami = await fetchFn(`${base}/sessions/whoami`, {
      headers: { Cookie: original, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return fail("verify");
  }
  if (whoami.status !== 401) return fail("verify", whoami.status);
  return { ok: true, setCookies: collect() };
}

export type RealLogoutResult =
  | { readonly ok: true; readonly setCookies: readonly string[] }
  | { readonly ok: false };

/**
 * real モードのログアウト: Kratos の失効 (検証つき) → Hydra token の revoke (best effort) の順。
 * Kratos の失効に成功しなければ ok:false を返し、Hydra の revoke もしない
 * (呼び出し側はアプリの session を残し、成功として扱わない)。
 * ok:true の setCookies は、Kratos が設定した `ory_kratos*` の Set-Cookie。
 */
export async function performRealLogout(
  req: Request,
  config: RealAuthConfig,
  session: AppSession | null,
  deps: LogoutDeps = {},
): Promise<RealLogoutResult> {
  const kratos = await logoutKratos(req, config.kratosPublicUrl, deps);
  if (!kratos.ok) return { ok: false };

  if (session) {
    const fetchFn: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
    const revoke = async (token: string): Promise<void> => {
      await fetchFn(`${config.hydraPublicUrl}/oauth2/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: "Basic " + btoa(`${config.hydraClientId}:${config.hydraClientSecret}`),
        },
        body: new URLSearchParams({ token }),
      });
    };
    const revocations: Promise<void>[] = [revoke(session.accessToken)];
    if (session.refreshToken) revocations.push(revoke(session.refreshToken));
    await Promise.allSettled(revocations);
  }

  return { ok: true, setCookies: kratos.setCookies };
}
