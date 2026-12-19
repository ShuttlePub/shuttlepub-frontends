// ============================================================
// 認証世代 (実モードだけ。RE-04 の「別のアカウントでログイン」)
//
// 押した時点より前に始まった A の OAuth の callback・作られた応答・refresh の書き戻しが、あとから A の session を復活させないための仕組み。
// - 世代は `ratcap_auth_gen` cookie。発行するのは `POST /auth/login` の成功だけ (ログインのたびに新しい値)。
// - `GET /auth/oauth/start` は、そのときの世代を PendingOAuth に封印する (なければ空)。
// - `GET /auth/callback` は、PendingOAuth の世代が要求の世代 cookie と一致したときだけ session を作り、世代を引き継ぐ。
// - session の読み手 (`/auth/session`・GraphQL・管理画面の SSR) は、session の世代が世代 cookie と一致したときだけ認証済みとする。
//   refresh は session を展開するので世代は保たれ、世代 cookie は書かない。
// 型は auth-core の AppSession・PendingOAuth に項目を足したものを、この app の中だけで使う (auth-core・auth-bun は変えない)。
// ============================================================

import {
  base64UrlDecode,
  clearCookieHeader,
  getCookieValue,
  getOAuthState,
  getRealSession,
  isSessionExpiringSoon,
  randomBase64Url,
  refreshAccessToken,
  setCookieHeader,
  setRealSessionCookie,
  OAUTH_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  type AppSession,
  type FetchFn,
  type PendingOAuth,
  type SessionAdapter,
} from "@shuttlepub/auth-bun";

export const AUTH_GEN_COOKIE_NAME = "ratcap_auth_gen";

export type GenSession = AppSession & { gen?: string };
export type GenPending = PendingOAuth & { gen?: string };

/** `POST /auth/login` の成功で発行する新しい世代の cookie (Path=/; HttpOnly; SameSite=Lax、https では Secure。Max-Age なし)。 */
export function newGenerationCookie(): string {
  return setCookieHeader(AUTH_GEN_COOKIE_NAME, randomBase64Url(32));
}

export function clearGenerationCookie(): string {
  return clearCookieHeader(AUTH_GEN_COOKIE_NAME);
}

/** 要求の世代 cookie の値。なし・空・同名が複数なら null。 */
export function currentGeneration(req: Request): string | null {
  return getCookieValue(req, AUTH_GEN_COOKIE_NAME);
}

/** 世代を持つもの (session・PendingOAuth) の世代が、要求の世代 cookie と一致するか。どちらかがない・空・不一致・cookie が複数ならいずれも false。 */
export function isCurrentGeneration(req: Request, holder: { readonly gen?: unknown }): boolean {
  const cookie = currentGeneration(req);
  return cookie !== null && typeof holder.gen === "string" && holder.gen !== "" && holder.gen === cookie;
}

/** `GET /auth/oauth/start` が封印する PendingOAuth: そのときの世代 (なければ空) を持たせる。 */
export function pendingWithGeneration(req: Request, pending: PendingOAuth): GenPending {
  return { ...pending, gen: currentGeneration(req) ?? "" };
}

/** 世代が一致する session だけを返す (一致しなければ未認証)。Set-Cookie は出さない。 */
export async function getCurrentSession(req: Request): Promise<GenSession | null> {
  const session: GenSession | null = await getRealSession(req);
  return session !== null && isCurrentGeneration(req, session) ? session : null;
}

/** GraphQL 用: アダプタの getSession を世代で絞る。refresh・seal・clear は元のものに任せる (refresh は session を展開するので世代は保たれる)。 */
export function withGeneration<S extends { accessToken: string }>(adapter: SessionAdapter<S>): SessionAdapter<S> {
  return {
    ...adapter,
    async getSession(req) {
      const session = await adapter.getSession(req);
      return session !== null && isCurrentGeneration(req, session as { gen?: unknown }) ? session : null;
    },
  };
}

// ---------------------------------------------------------------- GET /auth/session

export type SessionRequestDeps = {
  readonly getSession: (req: Request) => Promise<GenSession | null>;
  readonly refresh: (session: AppSession) => Promise<AppSession | null>;
  readonly isExpiringSoon: (session: AppSession) => boolean;
  readonly setSessionCookie: (headers: Headers, session: AppSession) => Promise<void>;
  readonly clearSessionCookie: () => string;
  readonly now?: () => number;
};

export const realSessionRequestDeps: SessionRequestDeps = {
  getSession: getRealSession,
  refresh: refreshAccessToken,
  isExpiringSoon: isSessionExpiringSoon,
  setSessionCookie: setRealSessionCookie,
  clearSessionCookie: () => clearCookieHeader(SESSION_COOKIE_NAME),
};

/** GET /auth/session: session cookie (と世代) の確認と、期限が近いときの lazy refresh。refresh で書き戻すのは session cookie だけ。 */
export async function handleSessionRequest(req: Request, deps: SessionRequestDeps): Promise<Response> {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const session = await deps.getSession(req);
  if (session === null || !isCurrentGeneration(req, session)) {
    console.log("GET /auth/session: no valid session");
    return Response.json({ authenticated: false }, { status: 401 });
  }

  if (deps.isExpiringSoon(session)) {
    const refreshed = await deps.refresh(session);
    if (refreshed) {
      const headers = new Headers({ "Content-Type": "application/json" });
      await deps.setSessionCookie(headers, refreshed);
      return new Response(
        JSON.stringify({ authenticated: true, username: refreshed.email || refreshed.sub || "unknown" }),
        { status: 200, headers },
      );
    }
    // Refresh failed but token not yet expired — serve stale
    if (session.expiresAt > now()) {
      return Response.json({ authenticated: true, username: session.email || session.sub || "unknown" });
    }
    // Expired and no refresh — force re-login
    const headers = new Headers({ "Content-Type": "application/json" });
    headers.append("Set-Cookie", deps.clearSessionCookie());
    return new Response(JSON.stringify({ authenticated: false }), { status: 401, headers });
  }

  return Response.json({ authenticated: true, username: session.email || session.sub || "unknown" });
}

// ---------------------------------------------------------------- GET /auth/callback

export type CallbackDeps = {
  readonly hydra: { readonly publicUrl: string; readonly clientId: string; readonly clientSecret: string; readonly redirectUri: string };
  readonly fetch?: FetchFn;
  readonly getPending: (req: Request) => Promise<GenPending | null>;
  readonly setSessionCookie: (headers: Headers, session: AppSession) => Promise<void>;
  readonly clearOAuthCookie: () => string;
  readonly now?: () => number;
};

export function realCallbackDeps(hydra: CallbackDeps["hydra"]): CallbackDeps {
  return {
    hydra,
    getPending: getOAuthState,
    setSessionCookie: setRealSessionCookie,
    clearOAuthCookie: () => clearCookieHeader(OAUTH_COOKIE_NAME),
  };
}

/**
 * GET /auth/callback: code を token に交換して session cookie を発行する。
 * state が一致しても、PendingOAuth の世代が要求の世代 cookie と違えば (押した時点より前に始まった A の認可) `invalid_state` で、token の交換は行わない。
 */
export async function handleCallback(req: Request, deps: CallbackDeps): Promise<Response> {
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const fetchFn: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const failure = (reason: string): Response => {
    const headers = new Headers({ Location: `/login?error=${encodeURIComponent(reason)}` });
    headers.append("Set-Cookie", deps.clearOAuthCookie());
    return new Response(null, { status: 302, headers });
  };

  // Hydra error redirect
  if (error) {
    console.error("OAuth2 error:", error, url.searchParams.get("error_description"));
    return failure(error);
  }

  if (!code || !state) return failure("missing_params");

  // Validate state (and the generation) from the encrypted cookie
  const pendingOAuth = await deps.getPending(req);
  if (!pendingOAuth || pendingOAuth.state !== state || !isCurrentGeneration(req, pendingOAuth)) return failure("invalid_state");

  // Check TTL
  if (pendingOAuth.expiresAt < now()) return failure("state_expired");

  // Exchange code for tokens
  try {
    const tokenResp = await fetchFn(`${deps.hydra.publicUrl}/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": "Basic " + btoa(`${deps.hydra.clientId}:${deps.hydra.clientSecret}`),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: deps.hydra.redirectUri,
        code_verifier: pendingOAuth.codeVerifier,
      }),
    });

    if (!tokenResp.ok) {
      console.error("Token exchange failed:", tokenResp.status, await tokenResp.text());
      return failure("token_exchange_failed");
    }

    const tokens = await tokenResp.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope: string;
      token_type: string;
      id_token?: string;
    };

    // Decode id_token for user info (JWT payload, no verification needed — we just got it from Hydra)
    let email: string | undefined;
    let sub: string | undefined;
    if (tokens.id_token) {
      try {
        const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(tokens.id_token.split(".")[1]!))) as { sub?: string; email?: string };
        sub = payload.sub;
        email = payload.email;
      } catch { /* ignore malformed id_token */ }
    }

    const session: GenSession = {
      v: 1,
      sub,
      email,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      tokenType: "Bearer",
      scope: tokens.scope,
      expiresAt: now() + tokens.expires_in,
      gen: pendingOAuth.gen,
    };

    console.log("OAuth callback: token exchange success, setting session cookie. sub:", sub, "email:", email, "expiresAt:", session.expiresAt);

    const headers = new Headers();
    await deps.setSessionCookie(headers, session);
    // Clear OAuth state cookie
    headers.append("Set-Cookie", deps.clearOAuthCookie());
    headers.set("Location", pendingOAuth.returnTo);
    return new Response(null, { status: 302, headers });
  } catch (err) {
    console.error("Token exchange error:", err);
    return failure("token_exchange_error");
  }
}
