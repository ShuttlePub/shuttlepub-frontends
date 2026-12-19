import { buildCookieHeader, parseCookieValue, pkceChallenge, problemOf, type Language } from "@shuttlepub/auth-core";
import { errorResponse } from "./consent-common.ts";
import { renderFailedResult, upstreamHeaders, type LinkConsentRuntime } from "./link-consent.ts";
import { switchReturnPath } from "./link-consent-view.ts";

export type SwitchLogoutResult =
  | { readonly ok: true; readonly setCookies: readonly string[] }
  | { readonly ok: false };

/** 切替 (別のアカウントでログイン) の経路。実モードの BFF だけが渡す。無ければ mock と同じく、ログアウトせずログイン画面へ送るだけ。 */
export type SwitchAccountConfig = {
  /** 今の利用者をログアウトする。Kratos の失効に成功しなければ ok:false を返し、cookie は何も変えない (呼び出し側で cookie を付けない)。 */
  readonly logout: (request: Request) => Promise<SwitchLogoutResult>;
  /** 引換が返す URL の検査に使う Hydra の公開 URL (BFF の HYDRA_PUBLIC_URL)。 */
  readonly hydraPublicUrl: string;
  readonly secure: boolean;
  readonly seal: (value: unknown) => Promise<string>;
  readonly unseal: (value: string) => Promise<unknown>;
  /** 現在時刻 (Unix 秒)。試験で差し替える。 */
  readonly now?: () => number;
};

export const SWITCH_COOKIE_NAME = "ratcap_switch";
const SWITCH_COOKIE_PATH = "/oauth2/consent";
const SWITCH_COOKIE_TTL_SECONDS = 1800;
const UPSTREAM_TIMEOUT_MS = 10_000;
const TICKET_PATH = "/oauth2/consent/link/switch/ticket";
const REDEEM_PATH = "/oauth2/consent/link/switch/redeem";
const MAX_CHALLENGE = 4096;

type SwitchCookie = {
  readonly kind: "switch";
  readonly v: 1;
  readonly ref: string;
  readonly ticket: string;
  readonly exp: number;
};

function nowSeconds(config: SwitchAccountConfig): number {
  return config.now === undefined ? Math.floor(Date.now() / 1000) : config.now();
}

function isSwitchCookie(value: unknown): value is SwitchCookie {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record["kind"] === "switch" && record["v"] === 1 && typeof record["ref"] === "string" && typeof record["ticket"] === "string"
    && record["ticket"] !== "" && typeof record["exp"] === "number";
}

function setSwitchCookie(config: SwitchAccountConfig, value: string): string {
  return buildCookieHeader(config.secure, SWITCH_COOKIE_NAME, value, { path: SWITCH_COOKIE_PATH, maxAge: SWITCH_COOKIE_TTL_SECONDS });
}

function clearSwitchCookie(config: SwitchAccountConfig): string {
  return buildCookieHeader(config.secure, SWITCH_COOKIE_NAME, "", { path: SWITCH_COOKIE_PATH, maxAge: 0 });
}

/**
 * 有効な引換券の cookie の券。同名が複数・改変・`kind` 違い・期限切れ・`ref` の不一致は、cookie がないものとして扱う (null)。
 * `ref` は URL の challenge の sha256 の base64url: 別の challenge の券を送らないため。
 */
export async function readSwitchTicket(request: Request, config: SwitchAccountConfig, challenge: string): Promise<string | null> {
  const raw = parseCookieValue(request.headers.get("cookie"), SWITCH_COOKIE_NAME);
  if (raw === null) return null;
  let value: unknown;
  try {
    value = await config.unseal(raw);
  } catch {
    value = null;
  }
  if (!isSwitchCookie(value) || value.exp <= nowSeconds(config)) {
    console.warn("link consent switch: ignoring an invalid ratcap_switch cookie");
    return null;
  }
  return value.ref === (await pkceChallenge(challenge)) ? value.ticket : null;
}

function redirectTo(location: string, setCookies: readonly string[] = []): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

async function jsonOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * POST /oauth2/consent/switch (CSRF は呼び出し側で確認済み)。「別のアカウントでログイン」を押した時点のログアウト。
 * 次の 2 つが揃ったときだけログアウトして引換券の cookie を付け、そうでなければ cookie を 1 つも変えずに、今と同じ遷移 (ログイン画面) だけを返す。
 * 券の発行が 200 である。Kratos の logout が成功した。
 */
export async function handleSwitchPost(
  request: Request,
  runtime: LinkConsentRuntime,
  config: SwitchAccountConfig | undefined,
  language: Language,
): Promise<Response> {
  let challenge: FormDataEntryValue | null;
  try {
    challenge = (await request.formData()).get("consent_challenge");
  } catch {
    return errorResponse(language, 400);
  }
  if (typeof challenge !== "string" || challenge === "" || challenge.length > MAX_CHALLENGE) return errorResponse(language, 400);
  const target = switchReturnPath(challenge);
  if (config === undefined) return redirectTo(target);

  let ticket: string | null = null;
  try {
    const issued = await runtime.fetch(`${runtime.emumetApiUrl}${TICKET_PATH}`, {
      method: "POST",
      headers: upstreamHeaders(request, { "Content-Type": "application/json" }),
      body: JSON.stringify({ consent_challenge: challenge }),
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (issued.status === 200) {
      const body = (await jsonOf(issued)) as { readonly type?: unknown; readonly switch_ticket?: unknown } | null;
      if (body?.type === "link_consent_switch_ticket" && typeof body.switch_ticket === "string" && body.switch_ticket !== "") ticket = body.switch_ticket;
    }
  } catch {
    ticket = null;
  }
  if (ticket === null) return redirectTo(target);

  let logout: SwitchLogoutResult;
  try {
    logout = await config.logout(request);
  } catch {
    logout = { ok: false };
  }
  if (!logout.ok) return redirectTo(target);

  const sealed = await config.seal({
    kind: "switch",
    v: 1,
    ref: await pkceChallenge(challenge),
    ticket,
    exp: nowSeconds(config) + SWITCH_COOKIE_TTL_SECONDS,
  } satisfies SwitchCookie);
  return redirectTo(target, [...logout.setCookies, setSwitchCookie(config, sealed)]);
}

/** 引換が返した URL が、再開の URL として正しいか。Hydra の公開 URL の origin と `/oauth2/auth` に完全一致し、`prompt` がちょうど `login` の 1 つ。 */
export function isResumeUrl(value: unknown, hydraPublicUrl: string): value is string {
  if (typeof value !== "string" || value.includes("#")) return false;
  let url: URL;
  let hydra: URL;
  try {
    url = new URL(value);
    hydra = new URL(hydraPublicUrl);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return false;
  if (url.origin !== hydra.origin) return false;
  if (url.pathname !== `${hydra.pathname.replace(/\/+$/, "")}/oauth2/auth`) return false;
  const prompts = url.searchParams.getAll("prompt");
  return prompts.length === 1 && prompts[0] === "login";
}

/**
 * 同意の GET が 403 で、有効な券の cookie の ref が一致したときだけ呼ぶ。Emumet に引換を頼み、返された URL (検査に通ったもの) へ 302 する。
 * 券を消費した (または消費済みと分かった) ときは cookie を消し、消費前かもしれない失敗は cookie を残す (再読み込みで再試行できる)。
 */
export async function redeemSwitchTicket(
  request: Request,
  runtime: LinkConsentRuntime,
  config: SwitchAccountConfig,
  language: Language,
  challenge: string,
  ticket: string,
): Promise<Response> {
  const finish = async (consumed: boolean): Promise<Response> => {
    const failed = await renderFailedResult(request, runtime, language, challenge);
    if (consumed) failed.headers.append("Set-Cookie", clearSwitchCookie(config));
    return failed;
  };
  let upstream: Response;
  try {
    upstream = await runtime.fetch(`${runtime.emumetApiUrl}${REDEEM_PATH}`, {
      method: "POST",
      headers: upstreamHeaders(request, { "Content-Type": "application/json" }),
      body: JSON.stringify({ consent_challenge: challenge, switch_ticket: ticket }),
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return finish(false);
  }
  const body = await jsonOf(upstream);
  if (upstream.status === 200) {
    const target = (body as { readonly redirect_to?: unknown } | null)?.redirect_to;
    if (isResumeUrl(target, config.hydraPublicUrl)) {
      const headers = new Headers({ Location: target, "Cache-Control": "no-store" });
      headers.append("Set-Cookie", clearSwitchCookie(config));
      return new Response(null, { status: 302, headers });
    }
    console.warn("link consent switch: the resume URL was refused (not the configured Hydra authorize endpoint with prompt=login)");
    return finish(true);
  }
  const code = problemOf(body)?.code;
  if ((upstream.status === 409 && code === "switch_ticket_invalid") || upstream.status === 410 || upstream.status === 422) return finish(true);
  return finish(false);
}
