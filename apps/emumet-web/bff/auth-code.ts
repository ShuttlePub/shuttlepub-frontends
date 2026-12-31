// ============================================================
// メールのコードの送信と提出 (実モード)。Kratos の browser flow を BFF が代理し、csrf は BFF が封印して持ち回る。
//
// 送信は 1 要求で完結する: permit を 1 回 (再試行しない) → 許可のときだけ新しい flow → 送信 → 結果が分からなければ 1 回照会。
// 応答は permit の結果だけで決める (Kratos の結果・登録の有無は出さない)。
// ============================================================

import { type FetchFn } from "@shuttlepub/auth-bun";
import { type LoginProcedure } from "./auth-proc-cookie.ts";

export const UPSTREAM_TIMEOUT_MS = 5000;
/** flow の残りがこれ未満なら送らない (コードの寿命 600 秒 + 60 秒)。 */
export const MIN_FLOW_REMAINING_MS = 660_000;

export type KratosDeps = {
  readonly kratosPublicUrl: string;
  readonly fetch?: FetchFn;
  readonly timeoutMs?: number;
};

export type PermitDeps = {
  /** Emumet の内部 listener (認証メールの permit)。 */
  readonly url: string;
  readonly secret: string;
};

export type CodeDeps = KratosDeps & {
  readonly permit: PermitDeps;
  /** 現在時刻 (ms)。 */
  readonly now?: () => number;
};

/** 送信の公開の応答。 */
export type SendState =
  | { readonly state: "sent" }
  | { readonly state: "wait"; readonly after_secs: number }
  | { readonly state: "limited"; readonly retry_at: string };

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (value.length > 254 || !/^[\x21-\x7e]+$/.test(value)) return null;
  return value.split("@").length === 2 && !value.startsWith("@") && !value.endsWith("@") ? value : null;
}

/** 期限つきの upstream 呼び出し。redirect は追わない。接続失敗・時間切れは null。 */
export async function upstream(deps: KratosDeps, url: string, init: RequestInit = {}): Promise<{ readonly response: Response; readonly body: unknown } | null> {
  const fetchFn: FetchFn = deps.fetch ?? ((input, options) => fetch(input, options));
  try {
    const response = await fetchFn(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(deps.timeoutMs ?? UPSTREAM_TIMEOUT_MS) });
    const body: unknown = await response.json().catch(() => null);
    return { response, body };
  } catch {
    return null;
  }
}

export function kratosUrl(deps: KratosDeps, path: string): string {
  return `${deps.kratosPublicUrl.replace(/\/+$/, "")}${path}`;
}

export type KratosFlow = {
  readonly id: string;
  readonly expiresAt: string;
  /** `名前=値`。作成の応答にない場合は空。 */
  readonly csrfCookie: string;
  readonly csrfToken: string;
};

/** Set-Cookie の中の Kratos の csrf cookie (`名前=値`)。 */
export function csrfCookieOf(response: Response): string {
  for (const header of response.headers.getSetCookie()) {
    const match = header.match(/^(csrf_token[^=;]*=[^;]*)/);
    if (match) return match[1]!;
  }
  return "";
}

export function csrfTokenOf(body: unknown): string {
  const nodes = (body as { ui?: { nodes?: { attributes?: { name?: unknown; value?: unknown } }[] } } | null)?.ui?.nodes;
  const value = nodes?.find((node) => node.attributes?.name === "csrf_token")?.attributes?.value;
  return typeof value === "string" ? value : "";
}

/** login の browser flow を作る。`cookie` は 2 段目で付けるブラウザの session cookie。作れなければ null。 */
export async function createLoginFlow(deps: KratosDeps, query: string, cookie?: string): Promise<KratosFlow | null> {
  const result = await upstream(deps, kratosUrl(deps, `/self-service/login/browser${query}`), {
    headers: { Accept: "application/json", ...(cookie === undefined ? {} : { Cookie: cookie }) },
  });
  if (result === null || result.response.status !== 200) return null;
  const body = result.body as { id?: unknown; expires_at?: unknown } | null;
  if (typeof body?.id !== "string" || typeof body.expires_at !== "string") return null;
  return { id: body.id, expiresAt: body.expires_at, csrfCookie: csrfCookieOf(result.response), csrfToken: csrfTokenOf(result.body) };
}

type Permit =
  | { readonly allowed: true; readonly permitId: string }
  | { readonly allowed: false; readonly state: SendState };

/** permit は 1 回だけ。許可でも上限でもない答え (拒否・503・時間切れ) は「送った後」と同じ表示にする。 */
async function requestPermit(deps: CodeDeps, recipient: string): Promise<Permit> {
  const sent: Permit = { allowed: false, state: { state: "sent" } };
  const result = await upstream(deps, `${deps.permit.url.replace(/\/+$/, "")}/auth-mail/permits`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${deps.permit.secret}` },
    body: JSON.stringify({ purpose: "login", recipient }),
  });
  if (result === null || result.response.status !== 200) {
    console.warn(`auth mail permit failed: ${result === null ? "unreachable" : `status=${result.response.status}`}`);
    return sent;
  }
  const body = result.body as { allowed?: unknown; permit_id?: unknown; limit?: unknown; retry_at?: unknown; retry_after_secs?: unknown } | null;
  if (body?.allowed === true && typeof body.permit_id === "string") return { allowed: true, permitId: body.permit_id };
  if (body?.limit === "interval" && typeof body.retry_after_secs === "number") return { allowed: false, state: { state: "wait", after_secs: body.retry_after_secs } };
  if (body?.limit === "hourly" && typeof body.retry_at === "string") return { allowed: false, state: { state: "limited", retry_at: body.retry_at } };
  return sent;
}

function sentEmail(body: unknown): boolean {
  return (body as { state?: unknown } | null)?.state === "sent_email";
}

/** 新しい flow にコードを送る。成立した flow を返し、不成立なら null。 */
async function sendToNewFlow(deps: CodeDeps, recipient: string, permitId: string): Promise<KratosFlow | null> {
  const now = deps.now ?? Date.now;
  const flow = await createLoginFlow(deps, "");
  if (flow === null || Date.parse(flow.expiresAt) - now() < MIN_FLOW_REMAINING_MS) return null;
  const headers = { Accept: "application/json", Cookie: flow.csrfCookie };
  const sent = await upstream(deps, kratosUrl(deps, `/self-service/login?flow=${encodeURIComponent(flow.id)}`), {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "code", identifier: recipient, csrf_token: flow.csrfToken, transient_payload: { permit_id: permitId } }),
  });
  // Kratos は送れたときも 400 で、flow の state が sent_email になる。本文を読めなければ結果は分からない
  if (sent !== null && sent.body !== null && sent.response.status < 500) return sentEmail(sent.body) ? flow : null;
  const inquiry = await upstream(deps, kratosUrl(deps, `/self-service/login/flows?id=${encodeURIComponent(flow.id)}`), { headers });
  return inquiry !== null && inquiry.response.status === 200 && sentEmail(inquiry.body) ? flow : null;
}

/** 初回の送信と再送。`procedure` は書き直す cookie の今の中身 (成立したときだけ変える)。 */
export async function sendLoginCode(deps: CodeDeps, recipient: string, procedure: LoginProcedure): Promise<{ readonly state: SendState; readonly procedure: LoginProcedure }> {
  const permit = await requestPermit(deps, recipient);
  if (!permit.allowed) return { state: permit.state, procedure };
  const flow = await sendToNewFlow(deps, recipient, permit.permitId);
  if (flow === null) return { state: { state: "sent" }, procedure };
  return {
    state: { state: "sent" },
    procedure: { ...procedure, gen: procedure.gen + 1, flowId: flow.id, flowExpiresAt: flow.expiresAt, csrfCookie: flow.csrfCookie, csrfToken: flow.csrfToken },
  };
}

export type SubmitResult =
  | { readonly kind: "success"; readonly response: Response; readonly session: string }
  /** 確定した失敗 (誤り・回数超過・flow の期限切れ)。csrf の cookie が変わったときだけ `procedure` を書き直す。 */
  | { readonly kind: "invalid"; readonly procedure: LoginProcedure | null }
  | { readonly kind: "unknown" };

/** cookie の flow にコードを提出する (成立した flow がある手続きだけ)。 */
export async function submitLoginCode(deps: KratosDeps, recipient: string, code: string, procedure: LoginProcedure): Promise<SubmitResult> {
  const result = await upstream(deps, kratosUrl(deps, `/self-service/login?flow=${encodeURIComponent(procedure.flowId)}`), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: procedure.csrfCookie },
    body: JSON.stringify({ method: "code", identifier: recipient, code, csrf_token: procedure.csrfToken }),
  });
  if (result === null || result.response.status >= 500) return { kind: "unknown" };
  const { response, body } = result;
  if (response.ok) {
    const session = sessionCookieOf(response);
    return session === null ? { kind: "unknown" } : { kind: "success", response, session };
  }
  const csrfCookie = csrfCookieOf(response);
  const csrfToken = csrfTokenOf(body);
  const changed = csrfCookie !== "" && csrfCookie !== procedure.csrfCookie && csrfToken !== "";
  return { kind: "invalid", procedure: changed ? { ...procedure, csrfCookie, csrfToken } : null };
}

/** 応答が設定した Kratos の session cookie (`ory_kratos_session=値`)。 */
export function sessionCookieOf(response: Response): string | null {
  for (const header of response.headers.getSetCookie()) {
    const match = header.match(/^(ory_kratos_session=[^;]+)/);
    if (match) return match[1]!;
  }
  return null;
}
