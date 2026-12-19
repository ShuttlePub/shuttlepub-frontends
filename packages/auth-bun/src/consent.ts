import { ConsentDecision, isConsentPageData, isLinkConsentCommitted, isShowLinkConsent, isSameOrigin, selectLanguage, TRANSLATIONS, type Language, type Translation } from "@shuttlepub/auth-core";
import { errorResponse, HTML_HEADERS } from "./consent-common.ts";
import {
  handleLinkPost,
  loadAccount,
  randomSubmissionId,
  renderFailedResult,
  renderLinkGetResponse,
  upstreamHeaders,
  type FetchFn,
  type LinkConsentRuntime,
} from "./link-consent.ts";
import { handleSwitchPost, readSwitchTicket, redeemSwitchTicket, type SwitchAccountConfig } from "./link-consent-switch.ts";
import { LINK_CONSENT_POST_PATH, LINK_CONSENT_SWITCH_PATH } from "./link-consent-view.ts";

const DEFAULT_AUTO_RETURN_DELAY_MS = 1500;

export type ConsentHandlerConfig = {
  readonly emumetApiUrl: string;
  readonly appOrigin: string;
  /**
   * Emumet の連携同意 (link) の処理 (専用の画面・POST /oauth2/consent/link・Kratos セッション cookie の転送) を有効にする。
   * emumet-web だけが明示的に true にする。省略・false (booskiff など) は従来どおりの通常の同意だけで、GET に cookie も付けない。
   */
  readonly linkConsent?: boolean;
  /** 連携同意 (link) の Emumet 呼び出しに使う fetch。省略時は global fetch (mock モードでは in-process の mock を渡す)。 */
  readonly fetch?: FetchFn;
  /** 連携同意の結果画面から接続元へ自動で戻るまでの時間 (ms)。null なら自動では戻さない (mock・visual 用)。 */
  readonly autoReturnDelayMs?: number | null;
  /** 提出 ID の生成。試験で値を固定するための差し替え (既定は 128 bit の乱数)。 */
  readonly newSubmissionId?: () => string;
  /** Kratos の公開 URL。あれば、転送する Kratos セッションの whoami で今のアカウントの表示名を取る (連携同意の画面のナビ・本文)。 */
  readonly kratosPublicUrl?: string | null;
  /** acct の @host (Emumet の公開ホストの設定 `EMUMET_PUBLIC_HOST` を解決した値)。null・省略なら @username だけを出す。 */
  readonly instanceHost?: string | null;
  /**
   * 「別のアカウントでログイン」を押した時点のログアウトと、引換券の引換。emumet-web の実モードだけが渡す。
   * 省略 (mock・booskiff) では、押してもログアウトせずログイン画面へ送るだけで、引換も行わない。
   */
  readonly switchAccount?: SwitchAccountConfig;
};

function linkRuntime(config: ConsentHandlerConfig): LinkConsentRuntime {
  return {
    emumetApiUrl: config.emumetApiUrl,
    appOrigin: config.appOrigin,
    fetch: config.fetch ?? ((input, init) => fetch(input, init)),
    autoReturnDelayMs: config.autoReturnDelayMs === undefined ? DEFAULT_AUTO_RETURN_DELAY_MS : config.autoReturnDelayMs,
    newSubmissionId: config.newSubmissionId ?? randomSubmissionId,
    kratosPublicUrl: config.kratosPublicUrl ?? null,
    instanceHost: config.instanceHost ?? null,
  };
}

function renderConsentPage(language: Language, data: {
  readonly consentChallenge: string;
  readonly clientName: string | null;
  readonly requestedScope: readonly string[];
}): Response {
  const translation: Translation = TRANSLATIONS[language];
  const clientName = data.clientName ?? translation.ui.genericAppName;
  const scopes = data.requestedScope.map((scope, index) => {
    const label = translation.scopes[scope] ?? scope;
    return `<li><input id="scope-${index}" type="checkbox" name="grant_scope" value="${Bun.escapeHTML(scope)}" checked><label for="scope-${index}">${Bun.escapeHTML(label)}</label></li>`;
  }).join("");
  const body = `<!doctype html>
<html lang="${language}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${Bun.escapeHTML(translation.ui.title)}</title><link rel="stylesheet" href="/style.css"><style>body{font-family:system-ui,sans-serif;max-width:42rem;margin:4rem auto;padding:0 1rem;color:#cdd6f4;background:#1e1e2e}main{background:#313244;padding:2rem;border-radius:.75rem}h1{margin-top:0}ul{list-style:none;padding:0}li{display:flex;gap:.75rem;margin:1rem 0}button{margin-right:.75rem;padding:.65rem 1rem}</style></head>
<body><main><h1>${Bun.escapeHTML(translation.ui.title)}</h1><p><strong>${Bun.escapeHTML(clientName)}</strong></p><p>${Bun.escapeHTML(translation.ui.description)}</p><form method="post" action="/oauth2/consent"><input type="hidden" name="consent_challenge" value="${Bun.escapeHTML(data.consentChallenge)}"><ul>${scopes}</ul><button type="submit" name="decision" value="allow">${Bun.escapeHTML(translation.ui.allow)}</button><button type="submit" name="decision" value="deny">${Bun.escapeHTML(translation.ui.deny)}</button></form></main></body>
</html>`;
  return new Response(body, { status: 200, headers: HTML_HEADERS });
}

function redirectResponse(response: Response): Response | null {
  const location = response.headers.get("location");
  return location === null ? null : new Response(null, { status: 302, headers: { Location: location } });
}

function passesCsrf(request: Request, expectedOrigin: string): boolean {
  const origin = request.headers.get("origin");
  if (origin !== null) return isSameOrigin(origin, expectedOrigin);
  const referer = request.headers.get("referer");
  return referer !== null && isSameOrigin(referer, expectedOrigin);
}

async function parseDecision(request: Request): Promise<ConsentDecision | null> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return null;
  }
  const challenge = form.get("consent_challenge");
  const decision = form.get("decision");
  if (typeof challenge !== "string" || challenge.length === 0 || typeof decision !== "string") return null;
  switch (decision) {
    case "allow": {
      const scopes = form.getAll("grant_scope");
      if (!scopes.every((scope) => typeof scope === "string")) return null;
      return { consent_challenge: challenge, accept: true, grant_scope: scopes };
    }
    case "deny":
      return { consent_challenge: challenge, accept: false };
    default:
      return null;
  }
}

async function handlePost(
  request: Request,
  config: ConsentHandlerConfig,
  language: Language,
): Promise<Response> {
  if (!passesCsrf(request, new URL(config.appOrigin).origin)) return errorResponse(language, 403);
  const decision = await parseDecision(request);
  if (decision === null) return errorResponse(language, 400);
  try {
    const upstream = await linkRuntime(config).fetch(`${config.emumetApiUrl}/oauth2/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(decision),
      redirect: "manual",
    });
    if (upstream.status === 302) return redirectResponse(upstream) ?? errorResponse(language, 502);
    if (upstream.status === 400) return errorResponse(language, 400);
    return errorResponse(language, 502);
  } catch {
    return errorResponse(language, 502);
  }
}

export function createConsentHandler(config: ConsentHandlerConfig): (request: Request) => Promise<Response> {
  return async (request) => {
    const language = selectLanguage(request.headers.get("accept-language"));
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
    }
    const linkEnabled = config.linkConsent === true;
    if (linkEnabled && url.pathname === LINK_CONSENT_POST_PATH) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      if (!passesCsrf(request, new URL(config.appOrigin).origin)) return errorResponse(language, 403);
      return handleLinkPost(request, linkRuntime(config), language);
    }
    if (linkEnabled && url.pathname === LINK_CONSENT_SWITCH_PATH) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      if (!passesCsrf(request, new URL(config.appOrigin).origin)) return errorResponse(language, 403);
      return handleSwitchPost(request, linkRuntime(config), config.switchAccount, language);
    }
    if (request.method === "POST") return handlePost(request, config, language);

    const challenge = url.searchParams.get("consent_challenge");
    if (challenge === null || challenge.length === 0) return errorResponse(language, 400);

    const runtime = linkRuntime(config);
    // 切替の経路: 有効な引換券の cookie と、この challenge に一致する ref があるときだけ。それ以外の GET は今どおり。
    let ticket: string | null = null;
    if (linkEnabled && config.switchAccount !== undefined) {
      ticket = await readSwitchTicket(request, config.switchAccount, challenge).catch(() => null);
    }
    const switchRoute = linkEnabled && config.switchAccount !== undefined && ticket !== null ? { config: config.switchAccount, ticket } : null;
    try {
      const upstream = await runtime.fetch(`${config.emumetApiUrl}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`, {
        redirect: "manual",
        ...(linkEnabled ? { headers: upstreamHeaders(request) } : {}),
      });
      if (upstream.status === 302) return redirectResponse(upstream) ?? errorResponse(language, 502);
      if (upstream.status === 403 && switchRoute !== null) return await redeemSwitchTicket(request, runtime, switchRoute.config, language, challenge, switchRoute.ticket);
      if (upstream.status !== 200 && !(linkEnabled && (upstream.status === 400 || upstream.status === 403 || upstream.status === 410))) {
        return switchRoute === null ? errorResponse(language, 502) : await renderFailedResult(request, runtime, language, challenge);
      }
      const data: unknown = await upstream.json();
      if (linkEnabled) {
        const isLinkPage = upstream.status !== 200 || isShowLinkConsent(data) || isLinkConsentCommitted(data);
        const account = isLinkPage ? await loadAccount(request, runtime) : null;
        const link = renderLinkGetResponse(upstream.status, data, runtime, language, challenge, undefined, account);
        if (link !== null) return link;
      }
      if (upstream.status !== 200 || !isConsentPageData(data)) return errorResponse(language, 502);
      return renderConsentPage(language, {
        consentChallenge: data.consent_challenge,
        clientName: data.client_name,
        requestedScope: data.requested_scope,
      });
    } catch {
      return switchRoute === null ? errorResponse(language, 502) : await renderFailedResult(request, runtime, language, challenge);
    }
  };
}
