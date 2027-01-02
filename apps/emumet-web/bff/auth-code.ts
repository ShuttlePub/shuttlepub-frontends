// ============================================================
// メールのコードの送信と提出 (実モード)。Kratos の browser flow を BFF が代理し、csrf は BFF が封印して持ち回る。
//
// 送信は 1 要求で完結する: permit を 1 回 (再試行しない) → 許可のときだけ新しい flow → 送信 → 結果が分からなければ 1 回照会。
// 応答は permit の結果だけで決める (Kratos の結果・登録の有無は出さない)。
// ============================================================

import { CookieJar, type FetchFn } from "@shuttlepub/auth-bun";
import { type CodeProcedure, type LoginProcedure, type RegistrationProcedure } from "./auth-proc-cookie.ts";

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

/** 作成の応答 (200) から flow を読む。読めなければ null。 */
export function flowOf(result: { readonly response: Response; readonly body: unknown } | null): KratosFlow | null {
  if (result === null || result.response.status !== 200) return null;
  const body = result.body as { id?: unknown; expires_at?: unknown } | null;
  if (typeof body?.id !== "string" || typeof body.expires_at !== "string") return null;
  return { id: body.id, expiresAt: body.expires_at, csrfCookie: csrfCookieOf(result.response), csrfToken: csrfTokenOf(result.body) };
}

/** browser flow を作る。`cookie` はブラウザの session cookie (2 段目・settings)。作れなければ null。 */
export async function createFlow(deps: KratosDeps, kind: CodeProcedure["purpose"], query: string, cookie?: string): Promise<KratosFlow | null> {
  return flowOf(await upstream(deps, kratosUrl(deps, `/self-service/${kind}/browser${query}`), {
    headers: { Accept: "application/json", ...(cookie === undefined ? {} : { Cookie: cookie }) },
  }));
}

export function createLoginFlow(deps: KratosDeps, query: string, cookie?: string): Promise<KratosFlow | null> {
  return createFlow(deps, "login", query, cookie);
}

type Permit =
  | { readonly allowed: true; readonly permitId: string }
  | { readonly allowed: false; readonly state: SendState };

/** Emumet の内部 listener (認証メールの permit・送信元・案内) を呼ぶ。 */
export function internal(deps: CodeDeps, path: string, body: Record<string, string>): ReturnType<typeof upstream> {
  return upstream(deps, `${deps.permit.url.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${deps.permit.secret}` },
    body: JSON.stringify(body),
  });
}

/** permit は 1 回だけ。許可でも上限でもない答え (拒否・503・時間切れ) は「送った後」と同じ表示にする。 */
async function requestPermit(deps: CodeDeps, purpose: CodeProcedure["purpose"], recipient: string): Promise<Permit> {
  const sent: Permit = { allowed: false, state: { state: "sent" } };
  const result = await internal(deps, "/auth-mail/permits", { purpose, recipient });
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

/** Kratos の code の手続きで宛先を運ぶ項目 (login は identifier、registration は traits)。 */
function addressOf(kind: CodeProcedure["purpose"], recipient: string): Record<string, unknown> {
  return kind === "login" ? { identifier: recipient } : { traits: { email: recipient } };
}

/** 新しい flow にコードを送る。成立した flow を返し、不成立なら null。 */
async function sendToNewFlow(deps: CodeDeps, kind: CodeProcedure["purpose"], recipient: string, permitId: string): Promise<KratosFlow | null> {
  const now = deps.now ?? Date.now;
  const flow = await createFlow(deps, kind, "");
  if (flow === null || Date.parse(flow.expiresAt) - now() < MIN_FLOW_REMAINING_MS) return null;
  const headers = { Accept: "application/json", Cookie: flow.csrfCookie };
  const sent = await upstream(deps, kratosUrl(deps, `/self-service/${kind}?flow=${encodeURIComponent(flow.id)}`), {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "code", ...addressOf(kind, recipient), csrf_token: flow.csrfToken, transient_payload: { permit_id: permitId } }),
  });
  // Kratos は送れたときも 400 で、flow の state が sent_email になる。本文を読めなければ結果は分からない
  if (sent !== null && sent.body !== null && sent.response.status < 500) return sentEmail(sent.body) ? flow : null;
  const inquiry = await upstream(deps, kratosUrl(deps, `/self-service/${kind}/flows?id=${encodeURIComponent(flow.id)}`), { headers });
  return inquiry !== null && inquiry.response.status === 200 && sentEmail(inquiry.body) ? flow : null;
}

function advanced<P extends CodeProcedure>(procedure: P, flow: KratosFlow): P {
  return { ...procedure, gen: procedure.gen + 1, flowId: flow.id, flowExpiresAt: flow.expiresAt, csrfCookie: flow.csrfCookie, csrfToken: flow.csrfToken };
}

export type Sent<P extends CodeProcedure> = { readonly state: SendState; readonly procedure: P };

/** 初回の送信と再送。`procedure` は書き直す cookie の今の中身 (成立したときだけ変える)。 */
export async function sendLoginCode(deps: CodeDeps, recipient: string, procedure: LoginProcedure): Promise<Sent<LoginProcedure>> {
  const permit = await requestPermit(deps, "login", recipient);
  if (!permit.allowed) return { state: permit.state, procedure };
  const flow = await sendToNewFlow(deps, "login", recipient, permit.permitId);
  return { state: { state: "sent" }, procedure: flow === null ? procedure : advanced(procedure, flow) };
}

/**
 * 登録の送信と再送。送信元の判定 (手続きで 1 回) → permit → 登録済みの照会 → Kratos。
 * 登録済みなら Emumet が案内メールを送り、Kratos は呼ばない。画面・応答・cookie の長さは登録の有無で変えない。
 */
export async function sendRegistrationCode(deps: CodeDeps, recipient: string, procedure: RegistrationProcedure, sourceHash: string | null): Promise<Sent<RegistrationProcedure>> {
  const sent = { state: "sent" } as const;
  let current = procedure;
  if (!current.sourceChecked) {
    if (sourceHash === null || !(await allowSource(deps, sourceHash))) return { state: sent, procedure: current };
    current = { ...current, sourceChecked: true };
  }
  const permit = await requestPermit(deps, "registration", recipient);
  if (!permit.allowed) return { state: permit.state, procedure: current };
  if (!(await isUnregistered(deps, permit.permitId, recipient))) return { state: sent, procedure: current };
  const flow = await sendToNewFlow(deps, "registration", recipient, permit.permitId);
  return { state: sent, procedure: flow === null ? current : advanced(current, flow) };
}

/** 送信元の上限。答えが得られなければ通さない。 */
async function allowSource(deps: CodeDeps, sourceHash: string): Promise<boolean> {
  const result = await internal(deps, "/auth-mail/registration-sources", { source_hash: sourceHash });
  if (result === null || result.response.status !== 200) {
    console.warn(`registration source check failed: ${result === null ? "unreachable" : `status=${result.response.status}`}`);
    return false;
  }
  return (result.body as { allowed?: unknown } | null)?.allowed === true;
}

/** 登録済みなら Emumet が permit を使って案内を積む。コードを送ってよいのは「未登録」と答えたときだけ。 */
async function isUnregistered(deps: CodeDeps, permitId: string, recipient: string): Promise<boolean> {
  const result = await internal(deps, "/auth-mail/registration-notices", { permit_id: permitId, recipient });
  if (result === null || result.response.status !== 200) {
    console.warn(`registration notice failed: ${result === null ? "unreachable" : `status=${result.response.status}`}`);
    return false;
  }
  return (result.body as { notified?: unknown } | null)?.notified === false;
}

export type SubmitResult =
  | { readonly kind: "success"; readonly response: Response; readonly session: string }
  /** 確定した失敗 (誤り・回数超過・flow の期限切れ)。csrf の cookie が変わったときだけ `procedure` を書き直す。 */
  | { readonly kind: "invalid"; readonly procedure: CodeProcedure | null }
  | { readonly kind: "unknown" };

/** cookie の flow にコードを提出する (成立した flow がある手続きだけ)。`transientPayload` は BFF が組み立てた登録の値。 */
export async function submitCode(deps: KratosDeps, recipient: string, code: string, procedure: CodeProcedure, transientPayload?: Record<string, string>): Promise<SubmitResult> {
  const result = await upstream(deps, kratosUrl(deps, `/self-service/${procedure.purpose}?flow=${encodeURIComponent(procedure.flowId)}`), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: procedure.csrfCookie },
    body: JSON.stringify({
      method: "code",
      ...addressOf(procedure.purpose, recipient),
      code,
      csrf_token: procedure.csrfToken,
      ...(transientPayload === undefined ? {} : { transient_payload: transientPayload }),
    }),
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

/** Kratos の応答が設定した `ory_kratos*` の cookie (csrf の cookie は渡さない)。 */
export function kratosSetCookies(response: Response): string[] {
  const jar = new CookieJar();
  jar.ingest(response);
  const headers = new Headers();
  jar.applyToResponse(headers);
  return headers.getSetCookie();
}
