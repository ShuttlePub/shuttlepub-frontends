import type { ScreenCase, ScreenFeature } from "./cases.ts";

/** Which checkout a capture run photographs. Only the baseline may lack a feature. */
export type CaptureSide = "branch" | "baseline";

export function captureSide(value: string | undefined): CaptureSide {
  if (value === undefined || value === "" || value === "branch") return "branch";
  if (value === "baseline") return "baseline";
  throw new Error(`CAPTURE_SIDE must be "branch" or "baseline", got ${JSON.stringify(value)}`);
}

/** ShuttlePub pages whose SSR HTML carries the feature markers (`/`, `/login`, the mute/block page, a person page). */
export const SHUTTLEPUB_PROBE_PATHS = ["/", "/login", "/settings/mute-block/domains", "/users/deals%40bot-farm.example", "/search"] as const;

/** SSR markers proving a feature exists in the running app (see cases.ts ScreenFeature). Pass the HTML of SHUTTLEPUB_PROBE_PATHS. */
export function featuresInShuttlePubHtml(html: string): Set<ScreenFeature> {
  const features = new Set<ScreenFeature>();
  if (html.includes('data-testid="app-shell"')) features.add("sns-shell");
  if (html.includes('class="sp-reaction-layer"')) features.add("quick-reaction");
  // D09: the reaction layer says that another server's emoji are reused through existing chips.
  if (html.includes('data-remote-emoji="reuse"')) features.add("remote-emoji");
  if (html.includes('data-testid="login-page"')) features.add("sns-login");
  // Only the mute/block page renders this marker; a baseline without the route serves NotFound there.
  if (html.includes('data-testid="mute-block"')) features.add("mute-block-settings");
  // Only the person page renders this marker; a baseline without the route serves NotFound there.
  if (html.includes('data-testid="user-page"')) features.add("domain-content");
  // D04: only the search screen renders this marker; a baseline serves the placeholder (data-testid="placeholder") there.
  if (html.includes('data-testid="search"')) features.add("note-search");
  return features;
}

/** The Emumet mock knows the mail code login (probe: POST /__mock/auth/scenario answers 204). */
export function featuresFromEmumetAuthProbe(status: number): Set<ScreenFeature> {
  return new Set<ScreenFeature>(status === 204 ? ["emumet-code-login"] : []);
}

/** The Emumet SSR knows the sign-up route (probe: GET /signup answers 200; a baseline answers 404). */
export function featuresFromEmumetSignupProbe(status: number): Set<ScreenFeature> {
  return new Set<ScreenFeature>(status === 200 ? ["emumet-signup"] : []);
}

/** SSR marker of the Emumet username dialog on /accounts/new (the create modal is part of the SSR page). */
export function featuresInEmumetHtml(html: string): Set<ScreenFeature> {
  const features = new Set<ScreenFeature>();
  if (html.includes("data-username-dialog")) features.add("emumet-username-ui");
  return features;
}

/** The Emumet mock knows the E15x Webhook destination scenarios (probe: POST /__mock/registration-gate/scenario). */
export const EMUMET_WEBHOOK_PROBE_SCENARIO = "webhook-multiple";

export function featuresFromEmumetScenarioProbe(status: number): Set<ScreenFeature> {
  return new Set<ScreenFeature>(status >= 200 && status < 300 ? ["emumet-webhook-endpoints"] : []);
}

/**
 * Splits cases into those to capture and those the checkout cannot serve yet.
 * Skipping is an explicit baseline-only policy: the skipped images show up as New in
 * the comparison report. On the branch side a missing feature is a failure, so a
 * broken screen can never pass by being skipped.
 */
export function selectCases(
  cases: readonly ScreenCase[],
  features: ReadonlySet<ScreenFeature>,
  side: CaptureSide,
): { capture: ScreenCase[]; skipped: ScreenCase[] } {
  const capture: ScreenCase[] = [];
  const skipped: ScreenCase[] = [];
  for (const item of cases) {
    const required = "requires" in item ? item.requires : undefined;
    if (required === undefined || features.has(required)) capture.push(item);
    else if (side === "baseline") skipped.push(item);
    else throw new Error(`${item.filename}: the branch checkout lacks the required screen feature "${required}"`);
  }
  return { capture, skipped };
}

/**
 * The Emumet SSR answers HTTP 404 for paths that are not Routes (admin-not-found-web). Probe: cookie-less GETs of a path that is not a Route
 * and of /admin; a baseline answers its 200 page for both, so only two 404s count.
 */
export const EMUMET_NOT_FOUND_PROBE_PATHS = { unknown: "/visual-route-not-found", admin: "/admin" } as const;

export function featuresFromEmumetNotFoundProbe(unknownStatus: number, adminStatus: number): Set<ScreenFeature> {
  return new Set<ScreenFeature>(unknownStatus === 404 && adminStatus === 404 ? ["emumet-not-found-404"] : []);
}

export type ExpectedDocumentStatus = 200 | 404;

/**
 * The HTTP status the main document of a case must answer. A case without `documentStatus` always answers 200. A case with
 * `documentStatus: 404` answers 404 where the feature exists; on a baseline that lacks it the old page (200) is the expected state,
 * and on the branch side a missing feature is a failure (the 404 must not be skipped).
 */
export function expectedDocumentStatus(item: ScreenCase, features: ReadonlySet<ScreenFeature>, side: CaptureSide): ExpectedDocumentStatus {
  const wanted = "documentStatus" in item ? item.documentStatus : undefined;
  if (wanted === undefined) return 200;
  if (features.has("emumet-not-found-404")) return wanted;
  if (side === "baseline") return 200;
  throw new Error(`${item.filename}: the branch checkout does not answer HTTP ${wanted} for the Emumet 404 page (feature "emumet-not-found-404")`);
}

/** What the browser observed for a response (Playwright's Response / Request reduced to the facts the exception needs). */
export type ObservedResponse = {
  readonly status: number;
  readonly url: string;
  readonly isMainFrame: boolean;
  readonly isNavigation: boolean;
  readonly resourceType: string;
};

/**
 * A 404 is not a failure only for the main document of a case that expects 404: the response of the main frame, a navigation request,
 * resource type `document`, the URL of the case itself and status 404. Static assets, APIs, other URLs, sub-frames and any other status
 * keep failing the capture.
 */
export function isExpectedDocumentNotFound(item: ScreenCase, serverUrl: string, expected: ExpectedDocumentStatus, response: ObservedResponse): boolean {
  return expected === 404
    && response.status === 404
    && response.isMainFrame
    && response.isNavigation
    && response.resourceType === "document"
    && response.url === `${serverUrl}${item.path}`;
}

/** Chromium's console line for that same 404 ("Failed to load resource: ... 404") at the case's own URL, only when the case expects 404. */
export function isExpectedDocumentNotFoundConsole(item: ScreenCase, serverUrl: string, expected: ExpectedDocumentStatus, message: { readonly url: string; readonly text: string }): boolean {
  return expected === 404 && message.url === `${serverUrl}${item.path}` && /Failed to load resource:.*404/.test(message.text);
}

/** The Emumet mock knows the link consent scenarios (probe: POST /__mock/consent/scenario with the default fixture; only its exact 204 counts, because a baseline without the route answers its SSR page with 200). */
export const EMUMET_LINK_CONSENT_PROBE_SCENARIO = { fixture: "e1" } as const;

export function featuresFromEmumetConsentProbe(status: number): Set<ScreenFeature> {
  return new Set<ScreenFeature>(status === 204 ? ["emumet-link-consent"] : []);
}

/** The Emumet mock knows the link management scenarios (probe: POST /__mock/links/scenario with the default one; only its exact 204 counts, because a baseline without the route answers its SSR page with 200). */
export const EMUMET_LINK_MANAGEMENT_PROBE_SCENARIO = { name: "default" } as const;

export function featuresFromEmumetLinksProbe(status: number): Set<ScreenFeature> {
  return new Set<ScreenFeature>(status === 204 ? ["emumet-link-management"] : []);
}

/** The Emumet mock knows the mock v9 link consent fixtures (probe: POST /__mock/consent/scenario with the `reasons` fixture; only its exact 204 counts, because a baseline mock rejects the unknown fixture with 400). */
export const EMUMET_LINK_CONSENT_V9_PROBE_SCENARIO = { fixture: "reasons" } as const;

export function featuresFromEmumetConsentV9Probe(status: number): Set<ScreenFeature> {
  return new Set<ScreenFeature>(status === 204 ? ["emumet-link-consent-v9"] : []);
}
