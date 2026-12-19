// ============================================================
// ログアウト (実モードだけ)。Kratos の logout を 1 つの関数 (logoutKratos) にして、
// 通常の `POST /auth/logout` (best-effort) と、「別のアカウントでログイン」の切替 (require-kratos) の両方で使う。
//
// Kratos の `logout_url` は、成功しても失敗しても 303 を返すので、状態コードでは成否が分からない。
// 成否は「元の session cookie で whoami を呼んで、直接の応答が 401 になった」ことで判定する。
// 応答の `logout_url` はたどらず、設定の URL と `logout_token` から組み立てる (session の cookie を、応答が指す先へ送らないため)。
// ============================================================

import {
  CookieJar,
  OAUTH_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  clearCookieHeader,
  getRealSession,
  kratosSessionCookie,
  type AppSession,
  type FetchFn,
} from "@shuttlepub/auth-bun";
import { clearGenerationCookie } from "./auth-generation.ts";

const KRATOS_TIMEOUT_MS = 3000;

export type LogoutDeps = {
  readonly kratosPublicUrl: string;
  readonly hydra: { readonly publicUrl: string; readonly clientId: string; readonly clientSecret: string };
  readonly fetch?: FetchFn;
  /** Hydra の token を失効させるために、session を (世代を照合せずに) 読む。 */
  readonly getSession?: (req: Request) => Promise<AppSession | null>;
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
 * - `ory_kratos_session` がない: Kratos を呼ばずに ok (失効させるログインがない)。同名が複数: Kratos を呼ばずに失敗 (どれが正規か分からず、失効を確かめられない)。
 * - flow の取得が 401: ok (すでに無効)。200 で `logout_token` があれば logout を呼ぶ。それ以外は失敗。
 * - 最後に、元の session cookie だけで whoami を呼び、直接の 401 のときだけ ok。3xx は追わない。
 * setCookies は、Kratos が設定した `ory_kratos*` の Set-Cookie (`csrf_token_*` を含まない)。成否にかかわらず返す。
 */
export async function logoutKratos(req: Request, deps: LogoutDeps): Promise<KratosLogoutResult> {
  const fetchFn: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = deps.timeoutMs ?? KRATOS_TIMEOUT_MS;
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const base = deps.kratosPublicUrl.replace(/\/+$/, "");
  const jar = new CookieJar();
  const collect = (): string[] => {
    const headers = new Headers();
    jar.applyToResponse(headers);
    return headers.getSetCookie();
  };
  const fail = (stage: "duplicate-cookie" | "flow" | "logout" | "verify", status?: number): KratosLogoutResult => {
    warn(`kratos logout failed: stage=${stage}${status === undefined ? "" : ` status=${status}`}`);
    return { ok: false, setCookies: collect() };
  };

  const cookies = sessionCookieCount(req);
  if (cookies === 0) return { ok: true, setCookies: [] };
  if (cookies > 1) return fail("duplicate-cookie");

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

export type LogoutMode = "best-effort" | "require-kratos";

export type LogoutResult =
  | { readonly ok: true; readonly setCookies: readonly string[] }
  | { readonly ok: false };

/**
 * ログアウト: Kratos の失効、Hydra の token の失効 (best effort)、cookie の削除 (session・認証世代・PendingOAuth) の順。返すのは Set-Cookie の一覧。
 * - best-effort (通常の `/auth/logout`): Kratos が失敗しても、あとの 2 つを行う (常に ok)。Kratos が設定した `ory_kratos*` の Set-Cookie は成否にかかわらず付ける。
 * - require-kratos (切替): Kratos の失効に成功しなければ、何もせず ok:false (Hydra の失効も cookie の削除も行わない)。
 */
export async function performLogout(req: Request, mode: LogoutMode, deps: LogoutDeps): Promise<LogoutResult> {
  const kratos = await logoutKratos(req, deps);
  if (mode === "require-kratos" && !kratos.ok) return { ok: false };

  const fetchFn: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
  let session: AppSession | null = null;
  try {
    session = await (deps.getSession ?? getRealSession)(req);
  } catch {
    session = null;
  }
  if (session !== null) {
    const revokeToken = async (token: string): Promise<void> => {
      await fetchFn(`${deps.hydra.publicUrl}/oauth2/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Authorization": "Basic " + btoa(`${deps.hydra.clientId}:${deps.hydra.clientSecret}`),
        },
        body: new URLSearchParams({ token }),
      });
    };
    const revocations: Promise<void>[] = [];
    if (session.accessToken) revocations.push(revokeToken(session.accessToken));
    if (session.refreshToken) revocations.push(revokeToken(session.refreshToken));
    await Promise.allSettled(revocations);
  }

  return {
    ok: true,
    setCookies: [
      clearCookieHeader(SESSION_COOKIE_NAME),
      clearGenerationCookie(),
      clearCookieHeader(OAUTH_COOKIE_NAME),
      ...kratos.setCookies,
    ],
  };
}
