import {
  isLinkConsentCommitted,
  isShowLinkConsent,
  problemOf,
  safeOrigin,
  safeRedirectUrl,
  type Language,
  type LinkMode,
  type LinkPostBody,
  type Problem,
} from "@shuttlepub/auth-core";
import { errorResponse } from "./consent-common.ts";
import {
  clientMetaOf,
  renderChoose,
  renderCommitted,
  renderResult,
  renderRetry,
  type ClientMeta,
  type ProfileMeta,
  type ViewContext,
} from "./link-consent-view.ts";

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type LinkConsentRuntime = {
  readonly emumetApiUrl: string;
  readonly appOrigin: string;
  readonly fetch: FetchFn;
  readonly autoReturnDelayMs: number | null;
  readonly newSubmissionId: () => string;
};

const SUBMISSION_ID = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_FIELD = 4096;

/** 128 bit の乱数 (hex 32 文字)。Profile 選択画面を描くたびに新しく作る。 */
export function randomSubmissionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Kratos のセッション cookie だけを Emumet へ転送する。同名が複数あれば (cookie tossing) 転送しない。 */
export function kratosSessionCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;
  const values: string[] = [];
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === "ory_kratos_session") values.push(rest.join("="));
  }
  const [only] = values;
  return values.length === 1 && only !== undefined && only !== "" ? `ory_kratos_session=${only}` : null;
}

export function upstreamHeaders(request: Request, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const cookie = kratosSessionCookie(request);
  return cookie === null ? { ...extra } : { ...extra, Cookie: cookie };
}

function viewContext(runtime: LinkConsentRuntime, language: Language, challenge: string): ViewContext {
  return {
    language,
    challenge,
    homeUrl: `${runtime.appOrigin.replace(/\/$/, "")}/`,
    appOrigin: runtime.appOrigin,
    autoReturnDelayMs: runtime.autoReturnDelayMs,
  };
}

async function jsonOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export type ChooseState = {
  readonly preselect: boolean;
  readonly start: "s1" | "s2";
  readonly banner: { readonly kind: "collection_moved"; readonly profileName: string } | null;
};

const DEFAULT_CHOOSE: ChooseState = { preselect: true, start: "s1", banner: null };
/** 選び直し (collection_moved / selection_stale の後) は Profile 選択の段から始める。 */
const RECHOOSE: ChooseState = { preselect: true, start: "s2", banner: null };

/**
 * GET /oauth2/consent の Emumet 応答のうち、link 用のものを画面にする。link 用でなければ null を返す
 * (呼び出し側が従来の通常同意として扱う)。
 */
export function renderLinkGetResponse(
  status: number,
  data: unknown,
  runtime: LinkConsentRuntime,
  language: Language,
  challenge: string,
  state: ChooseState = DEFAULT_CHOOSE,
): Response | null {
  const context = viewContext(runtime, language, challenge);
  if (status === 200) {
    if (isShowLinkConsent(data)) {
      return renderChoose(context, data, { submissionId: runtime.newSubmissionId(), preselect: state.preselect, start: state.start, banner: state.banner });
    }
    if (isLinkConsentCommitted(data)) {
      return renderCommitted(context, { profileName: data.profile_name, resumeToken: data.resume_token }, null);
    }
    return null;
  }
  const problem = problemOf(data);
  if (problem === null) return null;
  if (status === 410 && problem.code === "consent_expired") {
    return renderResult(context, { kind: "expired", returnOrigin: safeOrigin(problem["return_origin"]) });
  }
  if (status === 400 || status === 403) {
    return renderResult(context, { kind: "failed" });
  }
  return null;
}

export type Parsed =
  | { readonly kind: "deny"; readonly challenge: string; readonly client: ClientMeta | null }
  | { readonly kind: "resume"; readonly challenge: string; readonly resumeToken: string; readonly profileName: string; readonly client: ClientMeta | null }
  | {
    readonly kind: "select";
    readonly challenge: string;
    readonly submissionId: string;
    readonly profileId: string;
    readonly selectionToken: string;
    readonly includePrivate: boolean | null;
    readonly profile: ProfileMeta;
    readonly client: ClientMeta | null;
  };

function field(form: FormData, name: string): string | null {
  const value = form.get(name);
  return typeof value === "string" && value.length <= MAX_FIELD ? value : null;
}

function clientOf(form: FormData): ClientMeta | null {
  const name = field(form, "client_name");
  const origin = safeOrigin(field(form, "client_origin"));
  if (name === null || name === "" || origin === null) return null;
  return { name, origin, official: field(form, "client_official") === "1" };
}

export async function parseLinkForm(request: Request): Promise<Parsed | null> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return null;
  }
  const challenge = field(form, "consent_challenge");
  const decision = field(form, "decision");
  if (challenge === null || challenge === "") return null;
  const client = clientOf(form);
  if (decision === "deny") return { kind: "deny", challenge, client };
  if (decision !== "allow") return null;
  const resumeToken = field(form, "resume_token");
  if (resumeToken !== null) {
    if (resumeToken === "") return null;
    return { kind: "resume", challenge, resumeToken, profileName: field(form, "resume_profile_name") ?? "", client };
  }
  const submissionId = field(form, "submission_id");
  const profileId = field(form, "profile_id");
  if (submissionId === null || !SUBMISSION_ID.test(submissionId) || profileId === null || profileId === "") return null;
  const selectionToken = field(form, `selection_token:${profileId}`);
  if (selectionToken === null || selectionToken === "") return null;
  const includePrivate = field(form, `ipf:${profileId}`) === "1" ? form.has(`ip:${profileId}`) : null;
  return {
    kind: "select",
    challenge,
    submissionId,
    profileId,
    selectionToken,
    includePrivate,
    profile: { name: field(form, `name:${profileId}`) ?? "", username: field(form, `user:${profileId}`) ?? "" },
    client,
  };
}

/** BFF が Emumet に送る POST 本文。契約の例と同じ形・同じキーだけを作る。 */
export function postBodyOf(parsed: Extract<Parsed, { kind: "select" | "resume" }>): LinkPostBody {
  if (parsed.kind === "resume") return { consent_challenge: parsed.challenge, resume_token: parsed.resumeToken };
  return {
    consent_challenge: parsed.challenge,
    submission_id: parsed.submissionId,
    profile_id: parsed.profileId,
    selection_token: parsed.selectionToken,
    ...(parsed.includePrivate === null ? {} : { include_private: parsed.includePrivate }),
  };
}

function isMode(value: unknown): value is LinkMode {
  return value === "new" || value === "required" || value === "skip";
}

async function refetchChoose(
  request: Request,
  runtime: LinkConsentRuntime,
  language: Language,
  challenge: string,
  state: ChooseState,
): Promise<Response> {
  try {
    const upstream = await runtime.fetch(`${runtime.emumetApiUrl}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`, {
      redirect: "manual",
      headers: upstreamHeaders(request),
    });
    return renderLinkGetResponse(upstream.status, await jsonOf(upstream), runtime, language, challenge, state) ?? errorResponse(language, 502);
  } catch {
    return errorResponse(language, 502);
  }
}

async function handleDeny(request: Request, runtime: LinkConsentRuntime, language: Language, parsed: Extract<Parsed, { kind: "deny" }>): Promise<Response> {
  const context = viewContext(runtime, language, parsed.challenge);
  try {
    const upstream = await runtime.fetch(`${runtime.emumetApiUrl}/oauth2/consent`, {
      method: "POST",
      headers: upstreamHeaders(request, { "Content-Type": "application/json" }),
      body: JSON.stringify({ consent_challenge: parsed.challenge, accept: false }),
      redirect: "manual",
    });
    if (upstream.status === 302) {
      const redirectTo = safeRedirectUrl(upstream.headers.get("location"));
      return redirectTo === null ? errorResponse(language, 502) : renderResult(context, { kind: "deny", redirectTo, client: parsed.client });
    }
    const problem = problemOf(await jsonOf(upstream));
    if (upstream.status === 410) return renderResult(context, { kind: "expired", returnOrigin: safeOrigin(problem?.["return_origin"]) });
    if (upstream.status >= 400 && upstream.status < 500) return renderResult(context, { kind: "failed" });
    return errorResponse(language, 502);
  } catch {
    return errorResponse(language, 502);
  }
}

function retryOrResume(context: ViewContext, parsed: Extract<Parsed, { kind: "select" | "resume" }>): Response {
  if (parsed.kind === "resume") {
    return renderCommitted(context, { profileName: parsed.profileName, resumeToken: parsed.resumeToken }, parsed.client);
  }
  const client: ClientMeta = parsed.client ?? { name: "", origin: "", official: false };
  return renderRetry(context, {
    submissionId: parsed.submissionId,
    profileId: parsed.profileId,
    selectionToken: parsed.selectionToken,
    includePrivate: parsed.includePrivate,
    profile: parsed.profile,
    client,
  });
}

function classifyProblem(problem: Problem | null): string {
  return problem === null ? "" : problem.code;
}

export async function handleLinkPost(request: Request, runtime: LinkConsentRuntime, language: Language): Promise<Response> {
  const parsed = await parseLinkForm(request);
  if (parsed === null) return errorResponse(language, 400);
  if (parsed.kind === "deny") return handleDeny(request, runtime, language, parsed);

  const context = viewContext(runtime, language, parsed.challenge);
  let upstream: Response;
  try {
    upstream = await runtime.fetch(`${runtime.emumetApiUrl}/oauth2/consent/link`, {
      method: "POST",
      headers: upstreamHeaders(request, { "Content-Type": "application/json" }),
      body: JSON.stringify(postBodyOf(parsed)),
      redirect: "manual",
    });
  } catch {
    return retryOrResume(context, parsed);
  }
  const data = await jsonOf(upstream);
  const problem = problemOf(data);
  const code = classifyProblem(problem);

  if (upstream.status === 200) {
    const body = data as { readonly redirect_to?: unknown; readonly mode?: unknown } | null;
    const redirectTo = safeRedirectUrl(body?.redirect_to);
    if (redirectTo === null || !isMode(body?.mode)) return retryOrResume(context, parsed);
    return renderResult(context, {
      kind: "success",
      redirectTo,
      mode: body.mode,
      profile: parsed.kind === "select" ? parsed.profile : null,
      client: parsed.client,
    });
  }

  const fallbackName = parsed.kind === "select" ? parsed.profile.name : parsed.profileName;
  if (upstream.status === 409) {
    if (code === "collection_moved" && parsed.kind === "select") {
      const name = typeof problem?.["profile_name"] === "string" ? problem["profile_name"] : fallbackName;
      return refetchChoose(request, runtime, language, parsed.challenge, { preselect: false, start: "s2", banner: { kind: "collection_moved", profileName: name } });
    }
    if (code === "selection_stale" && parsed.kind === "select") {
      return refetchChoose(request, runtime, language, parsed.challenge, RECHOOSE);
    }
    if (code === "consent_committed" && typeof problem?.["resume_token"] === "string" && problem["resume_token"] !== "") {
      const name = typeof problem["profile_name"] === "string" ? problem["profile_name"] : fallbackName;
      return renderCommitted(context, { profileName: name, resumeToken: problem["resume_token"] }, parsed.client);
    }
    if (code === "consent_in_progress") return retryOrResume(context, parsed);
    return renderResult(context, { kind: "failed" });
  }
  if (upstream.status === 410) {
    const returnOrigin = safeOrigin(problem?.["return_origin"]);
    if (code === "consent_restart_required") return renderResult(context, { kind: "restart", returnOrigin });
    return renderResult(context, { kind: "expired", returnOrigin });
  }
  if (upstream.status >= 500 || upstream.status === 429 || upstream.status === 408) return retryOrResume(context, parsed);
  if (code === "submission_mismatch") console.error("link consent: submission_mismatch (BFF resent a different body for the same submission id)");
  return renderResult(context, { kind: "failed" });
}

export { clientMetaOf };
