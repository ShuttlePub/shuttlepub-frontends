import { CONSENT_CASES, CONSENT_PATH, type ConsentCase } from "./consent-cases.ts";

export const FIXED_TIME = "2026-01-15T12:00:00.000Z";
export const MOCK_IDENTIFIER = "visual-review@example.com";
export const MOCK_PASSWORD = "password";
/** The fixed mail code of the Emumet mock (bff/emumet/auth-mock.ts). */
export const MOCK_CODE = "123456";

export type ScreenApp = "Booskiff" | "Emumet" | "ShuttlePub";

export type DataState = "populated" | "empty";

/**
 * A screen feature a capture case depends on. The driver runs against both the PR
 * and the main checkout; a case whose feature the checkout does not have yet is
 * skipped on the baseline side only (CAPTURE_SIDE=baseline) and reported by compare
 * as a New image. On the branch side a missing feature fails the capture.
 *  - sns-shell: the ShuttlePub SNS layout (ui-spec v6), detected by the SSR marker
 *    data-testid="app-shell".
 *  - quick-reaction: the D03 quick reaction UI (picker, chips, favourites), detected by
 *    its SSR layer class="sp-reaction-layer".

 *  - emumet-link-consent-v9: the link consent screens of the approved mock v9 (fixtures reasons / reasons-many / blocked-many / long-name, the restart-home POST,
 *    the private-term and private-focus steps and the v9 texts), detected by POST /__mock/consent/scenario with the `reasons` fixture answering exactly 204
 *    (a baseline mock rejects the unknown fixture with 400). A baseline skips these cases (reported as New); the branch must have it.
 *  - emumet-not-found-404: the Emumet SSR answers HTTP 404 for a path that is not a Route and for /admin without a session (admin-not-found-web),
 *    detected by cookie-less GETs of /visual-route-not-found and /admin that both answer 404 (a baseline answers its 200 page for both).
 *    Only the cases that are new with it (a signed-out /admin/registration) require it; the cases that exist on a baseline too carry
 *    `documentStatus` instead, so they are still captured there (with the status the baseline serves).
 *  - emumet-link-consent: the Emumet link consent screens (flow A, plain HTML served by the BFF), detected by the mock-only
 *    POST /__mock/consent/scenario endpoint (answers 2xx; a baseline without it answers its SSR page).
 *  - emumet-link-management: the Emumet link management screens (flow B, inside the account detail), detected by the mock-only
 *    POST /__mock/links/scenario endpoint (answers 204; a baseline without it answers its SSR page).
 *  - emumet-code-login: the Emumet mail code login (C-50 to C-54), detected by the mock-only POST /__mock/auth/scenario
 *    (answers 204; a baseline without it answers its SSR page).
 *  - emumet-signup: the Emumet sign-up screens (C-60 to C-66) and the recovery code notice on the home screen (C-55),
 *    detected by GET /signup answering 200 (a baseline answers 404).
 *  - emumet-username-ui: the Emumet username screens (create modal, one-time set dialog, help), detected by
 *    the SSR marker data-username-dialog on /accounts/new.
 *  - sns-login: the ShuttlePub login screen (FA), detected by the /login SSR marker
 *    data-testid="login-page".
 *  - mute-block-settings: 設定 > ミュート・ブロック (D08 UI mock v5), detected by the SSR
 *    marker data-testid="mute-block" on /settings/mute-block/domains.
 *  - remote-emoji: D09 (another server's emoji chips: globe, :name:, picker without them),
 *    detected by the reaction layer's data-remote-emoji="reuse".
 *  - note-search: D04 post search (the /search screen of host note-search-ui ui-spec v2), detected by the SSR
 *    marker data-testid="search" on /search (a baseline serves the placeholder there).
 *  - domain-content: D08 second stage (post menu, hidden / revealed posts, 4-1 sheet,
 *    person page), detected by the SSR marker data-testid="user-page" on /users/….
 */
export type ScreenFeature = "emumet-not-found-404" | "emumet-link-consent" | "emumet-link-consent-v9" | "emumet-link-management" | "sns-shell" | "quick-reaction" | "emumet-username-ui" | "sns-login" | "emumet-webhook-endpoints" | "mute-block-settings" | "domain-content" | "remote-emoji" | "note-search" | "emumet-code-login" | "emumet-signup";

/**
 * ShuttlePub only. A case with a viewer is captured against the real-mode BFF (stub
 * ShuttlePub backend, no IdP is ever contacted) instead of the mock fixtures, as a
 * browser that has no session (signed-out) or sends a session cookie the BFF can no
 * longer use (session-expired). Signed-in real states need a real IdP: see the BFF
 * tests and the real-stack E2E.
 */
export type ScreenViewer = "signed-out" | "session-expired";

const routes = [
  { app: "Booskiff", id: "login", path: "/login", authenticated: false, data: "populated" },
  { app: "Booskiff", id: "drive-populated", path: "/drive", authenticated: true, data: "populated" },
  { app: "Booskiff", id: "drive-empty", path: "/drive", authenticated: true, data: "empty" },
  { app: "Booskiff", id: "drive-folder", path: "/drive", authenticated: true, data: "populated" },
  { app: "Booskiff", id: "file-detail", path: "/drive/files/file-design", authenticated: true, data: "populated" },
  { app: "Booskiff", id: "not-found", path: "/visual-route-not-found", authenticated: true, data: "populated" },
  { app: "Emumet", id: "login", path: "/login", authenticated: false, data: "populated" },
  // Emumet mail code login (C-51 code, C-53 authenticator app, C-54 recovery code). `authScenario` selects the mock
  // through /__mock/auth/scenario; capture.ts prepareCodeLogin reaches each screen by using the form.
  ...([
    ["login-code", {}],
    ["login-code-wait", { send: "wait" }],
    ["login-code-limited", { send: "limited", retryAt: "2026-01-15T12:30:00.000Z" }],
    ["login-code-retry", { submit: "retry" }],
    ["login-second-totp", { secondStep: "totp" }],
    ["login-second-recovery", { secondStep: "recovery", recoveryLeft: 4 }],
    ["login-second-recovery-low", { secondStep: "recovery", recoveryLeft: 2 }],
  ] as const).map(([id, authScenario]) => ({ app: "Emumet", id, path: "/login", authenticated: false, data: "populated", requires: "emumet-code-login", authScenario }) as const),
  // Emumet sign-up (C-60 email, C-61 / C-66 code) and the screens after it (C-62 passkey name, C-65 done). `signup` is the
  // button of C-60 that capture.ts prepareSignup presses to reach the code screen.
  { app: "Emumet", id: "signup", path: "/signup", authenticated: false, data: "populated", requires: "emumet-signup" },
  { app: "Emumet", id: "signup-code-passkey", path: "/signup", authenticated: false, data: "populated", requires: "emumet-signup", signup: "passkey で作る" },
  { app: "Emumet", id: "signup-code-mail", path: "/signup", authenticated: false, data: "populated", requires: "emumet-signup", signup: "メールで作る" },
  { app: "Emumet", id: "signup-passkey-name", path: "/signup/passkey", authenticated: true, data: "populated", requires: "emumet-signup" },
  { app: "Emumet", id: "signup-done", path: "/signup/done", authenticated: true, data: "populated", requires: "emumet-signup" },
  { app: "Emumet", id: "accounts-recovery-low", path: "/", authenticated: true, data: "populated", requires: "emumet-signup", authScenario: { recoveryLeft: 2 } },
  { app: "Emumet", id: "accounts-populated", path: "/", authenticated: true, data: "populated" },
  { app: "Emumet", id: "account-new", path: "/accounts/new", authenticated: true, data: "populated" },
  { app: "Emumet", id: "account-new-filled", path: "/accounts/new", authenticated: true, data: "populated" },
  // Username screens (profile-identity-web-adaptation): these states do not exist on a revision without
  // the username UI, so the baseline skips them (`requires`) and compare reports them as New.
  { app: "Emumet", id: "account-new-invalid", path: "/accounts/new", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-new-reserved", path: "/accounts/new", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-new-too-long", path: "/accounts/new", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-new-taken", path: "/accounts/new", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-new-confirm", path: "/accounts/new", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-detail-unset", path: "/accounts/acc_02", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-detail-set-modal", path: "/accounts/acc_02", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-detail-set-invalid", path: "/accounts/acc_02", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-detail-set-taken", path: "/accounts/acc_02", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-detail-set-confirm", path: "/accounts/acc_02", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-detail-already-set", path: "/accounts/acc_02", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "username-help", path: "/help/username", authenticated: true, data: "populated", requires: "emumet-username-ui" },
  { app: "Emumet", id: "account-detail", path: "/accounts/acc_01", authenticated: true, data: "populated" },
  { app: "Emumet", id: "account-detail-edit", path: "/accounts/acc_01", authenticated: true, data: "populated" },
  { app: "Emumet", id: "settings", path: "/settings", authenticated: true, data: "populated" },
  { app: "Emumet", id: "not-found", path: "/visual-route-not-found", authenticated: true, data: "populated", documentStatus: 404 },
  // Emumet D15 registration gate admin (ui-spec "mock A v5"). `scenario` selects the built-in mock state through the
  // mock-only /__mock/registration-gate/scenario endpoint before the page loads; every other Emumet case resets to
  // "default". main has no admin routes, so its capture of these paths is the 404 page.
  ...([
    ["admin-registration-not-opened", "not-opened"],
    ["admin-registration-open", "open"],
    ["admin-registration-open-degraded", "open-degraded"],
    ["admin-registration-suspended", "suspended"],
    ["admin-registration-auto-stopped", "auto-stopped"],
    ["admin-registration-auto-stopped-recovered", "auto-stopped-recovered"],
    ["admin-registration-admin-stopped", "admin-stopped"],
    ["admin-registration-override", "override"],
    ["admin-registration-override-ready", "override-ready"],
    ["admin-registration-enforcement-lost", "enforcement-lost"],
    ["admin-override-confirm", "not-opened"],
    ["admin-revoke-confirm", "override"],
    ["admin-notifications", "open-degraded"],
    ["admin-notifications-more", "notifications-many"],
    ["admin-not-found-for-member", "member"],
  ] as const).map(([id, scenario]) => ({ app: "Emumet", id, path: "/admin/registration", authenticated: true, data: "populated", scenario, ...(id === "admin-not-found-for-member" ? { documentStatus: 404 } as const : {}) }) as const),
  // No session: /admin/registration is the 404 page too (HTTP 404, no redirect to /login). New with admin-not-found-web, so a baseline skips it.
  { app: "Emumet", id: "admin-not-found-signed-out", path: "/admin/registration", authenticated: false, data: "populated", scenario: "default", documentStatus: 404, requires: "emumet-not-found-404" },
  ...([
    ["admin-webhook-healthy", "open"],
    ["admin-webhook-failed", "override"],
    ["admin-webhook-unset", "webhook-unset"],
    ["admin-webhook-misconfigured", "webhook-misconfigured"],
  ] as const).map(([id, scenario]) => ({ app: "Emumet", id, path: "/admin/webhook", authenticated: true, data: "populated", scenario }) as const),
  // E15x Webhook destinations (register / edit / delete, per-destination state, paged failures). A baseline whose
  // mock does not know these scenarios skips them (reported as New).
  ...([
    ["admin-webhook-multiple", "webhook-multiple"],
    ["admin-webhook-environment", "webhook-environment"],
    ["admin-webhook-secret-undecryptable", "webhook-secret-undecryptable"],
    ["admin-webhook-many-failures", "webhook-many-failures"],
    ["admin-webhook-add", "webhook-unset"],
    ["admin-webhook-edit", "open"],
  ] as const).map(([id, scenario]) => ({ app: "Emumet", id, path: "/admin/webhook", authenticated: true, data: "populated", scenario, requires: "emumet-webhook-endpoints" }) as const),
  // Emumet link consent (flow A, host contract link-consent-api): the plain-HTML screens of the BFF, driven by the mock-only
  // /__mock/consent/scenario and the steps of consent-cases.ts instead of a signed-in SPA page.
  ...CONSENT_CASES.map((consent) => ({ app: "Emumet", id: consent.id, path: CONSENT_PATH, authenticated: false, data: "populated", requires: "requires" in consent ? consent.requires : "emumet-link-consent", consent }) as const),
  // Emumet link management (flow B, mock B v3): the list (b1), the linked service's detail (b3) and the unlink
  // confirmation (b5) inside the account detail. `linksScenario` selects the stateful mock through the mock-only
  // /__mock/links/scenario; the steps (capture.ts prepareLinks) switch screens without changing the URL.
  ...([
    // b1
    ["links-none", "none"],
    ["links-one", "one"],
    ["links-multi", "multi"],
    ["links-cut", "cut"],
    ["links-cut-open", "cut"],
    ["links-susp", "susp"],
    ["links-susp-note", "susp"],
    ["links-org-admin", "org-admin"],
    ["links-org-member", "org-member"],
    ["links-unlinked", "multi"],
    ["links-gone", "gone"],
    // b1: the first load failed (the band under the heading; the retrying state is verified by emumet-verify.ts)
    ["links-load-failed", "load-fail"],
    // b3
    ["links-detail-holder", "one"],
    ["links-detail-other", "multi"],
    ["links-detail-no-holder", "multi-no-holder"],
    ["links-detail-member", "org-member"],
    ["links-detail-org-admin", "org-admin"],
    ["links-detail-saved", "multi"],
    ["links-detail-save-failed", "save-fail"],
    ["links-detail-not-requested", "multi"],
    ["links-detail-stopped", "cut"],
    ["links-detail-unlinked", "cut"],
    // b5
    ["links-confirm", "multi"],
    ["links-confirm-note", "multi"],
    ["links-confirm-holder", "one"],
    ["links-confirm-outage", "save-fail"],
  ] as const).map(([id, linksScenario]) => ({ app: "Emumet", id, path: "/accounts/acc_01", authenticated: true, data: "populated", linksScenario, requires: "emumet-link-management" }) as const),
  // ShuttlePub SNS shell (host intents/shuttlepub/features/quick-reaction-ui/ui-spec.md v6):
  // home timeline, post detail, compose modal, visibility menu, Profile switcher, settings.
  // home / not-found existed as F0 placeholders on main, so they compare as changed.
  { app: "ShuttlePub", id: "home", path: "/", authenticated: false, data: "populated" },
  { app: "ShuttlePub", id: "post-detail", path: "/posts/post-sora-zine", authenticated: false, data: "populated", requires: "sns-shell" },
  { app: "ShuttlePub", id: "compose", path: "/", authenticated: false, data: "populated", requires: "sns-shell" },
  { app: "ShuttlePub", id: "compose-visibility", path: "/", authenticated: false, data: "populated", requires: "sns-shell" },
  { app: "ShuttlePub", id: "profile-menu", path: "/", authenticated: false, data: "populated", requires: "sns-shell" },
  { app: "ShuttlePub", id: "settings", path: "/settings", authenticated: false, data: "populated", requires: "sns-shell" },
  // Quick reaction (D03, ui-spec v6 C / P / D / S): picker with favourites, picker without
  // favourites (P3), the undo toast after removing my reaction (C2), the reactor list (D1 / D3)
  // and the favourite chip menu with an unavailable favourite (S3 / S4).
  { app: "ShuttlePub", id: "reaction-picker", path: "/", authenticated: false, data: "populated", requires: "quick-reaction" },
  { app: "ShuttlePub", id: "reaction-picker-no-favorites", path: "/", authenticated: false, data: "populated", requires: "quick-reaction" },
  { app: "ShuttlePub", id: "reaction-undo", path: "/", authenticated: false, data: "populated", requires: "quick-reaction" },
  { app: "ShuttlePub", id: "reaction-detail", path: "/posts/post-kei-release", authenticated: false, data: "populated", requires: "quick-reaction" },
  // D09: another server's emoji chips (globe + :name:, image missing / deleted look the same) and the
  // picker, which never offers them.
  { app: "ShuttlePub", id: "reaction-remote", path: "/", authenticated: false, data: "populated", requires: "remote-emoji" },
  { app: "ShuttlePub", id: "reaction-remote-picker", path: "/", authenticated: false, data: "populated", requires: "remote-emoji" },
  { app: "ShuttlePub", id: "reaction-settings-menu", path: "/settings", authenticated: false, data: "populated", requires: "quick-reaction" },
  { app: "ShuttlePub", id: "not-found", path: "/visual-route-not-found", authenticated: false, data: "populated" },
  // FA login UI (no ui-spec entry; built from the shell's parts): the login screen,
  // the callback's fixed failure reasons and the session notice above the home screen.
  { app: "ShuttlePub", id: "login", path: "/login", authenticated: false, data: "populated", requires: "sns-login", viewer: "signed-out" },
  { app: "ShuttlePub", id: "login-denied", path: "/login?error=denied", authenticated: false, data: "populated", requires: "sns-login", viewer: "signed-out" },
  { app: "ShuttlePub", id: "login-failed", path: "/login?error=failed", authenticated: false, data: "populated", requires: "sns-login", viewer: "signed-out" },
  { app: "ShuttlePub", id: "home-signed-out", path: "/", authenticated: false, data: "populated", requires: "sns-login", viewer: "signed-out" },
  { app: "ShuttlePub", id: "home-session-expired", path: "/", authenticated: false, data: "populated", requires: "sns-login", viewer: "session-expired" },
  // D04 post search (note-search-ui ui-spec v2): the empty box, results of a keyword (marks, a folded content
  // warning, reply / quote kinds, text that looks like HTML), the author suggestions, the author chip and the
  // partial result of the time limit with its "continue" button.
  ...([
    ["search-empty", "/search"],
    ["search-results", "/search?q=%E6%A4%9C%E7%B4%A2"],
    ["search-suggest", "/search"],
    ["search-author", "/search"],
    ["search-interrupted", "/search?q=%E6%99%82%E9%96%93%E5%88%87%E3%82%8C"],
  ] as const).map(([id, path]) => ({ app: "ShuttlePub", id, path, authenticated: false, data: "populated", requires: "note-search" }) as const),
  // D08 mute/block settings (personal-domain-controls-web-ui, UI mock v5): both sub-pages
  // with the stateful mock's seed, and the block confirmation with detached follows.
  { app: "ShuttlePub", id: "mute-block-domains", path: "/settings/mute-block/domains", authenticated: false, data: "populated", requires: "mute-block-settings" },
  { app: "ShuttlePub", id: "mute-block-accounts", path: "/settings/mute-block/accounts", authenticated: false, data: "populated", requires: "mute-block-settings" },
  { app: "ShuttlePub", id: "mute-block-account-unblock", path: "/settings/mute-block/accounts", authenticated: false, data: "populated", requires: "mute-block-settings" },
  { app: "ShuttlePub", id: "mute-block-block-dialog", path: "/settings/mute-block/domains", authenticated: false, data: "populated", requires: "mute-block-settings" },
  // D08 second stage (personal-domain-controls-web-ui, ui-spec v5 1-1 / 3-x / 4-1, S8 mock): the
  // mock Profile mutes noisy.social and blocks bot-farm.example (BFF policy seed).
  ...([
    ["domain-post-menu", "/"],
    ["domain-post-hidden", "/posts/post-nana-playlist"],
    ["domain-post-revealed-block", "/posts/post-deals-sale"],
    ["domain-blocked-sheet", "/posts/post-deals-sale"],
    ["domain-quote-hidden", "/posts/post-ken-quote"],
    ["domain-quote-revealed", "/posts/post-ken-quote"],
    ["domain-replies", "/posts/post-sora-zine"],
    ["domain-user-hidden", "/users/deals%40bot-farm.example"],
    ["domain-user-revealed", "/users/deals%40bot-farm.example"],
    ["domain-user-list-hidden", "/users/ken%40other.example"],
  ] as const).map(([id, path]) => ({ app: "ShuttlePub", id, path, authenticated: false, data: "populated", requires: "domain-content" }) as const),
] as const satisfies readonly {
  app: ScreenApp; id: string; path: string; authenticated: boolean; data: DataState; scenario?: string; linksScenario?: string; requires?: ScreenFeature; viewer?: ScreenViewer; consent?: ConsentCase; documentStatus?: 404; authScenario?: object; signup?: string;
}[];

const viewports = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

/** Cases that write to the mock Emumet; the driver restarts that app afterwards so later cases see the seed data. */
export const MUTATES_SERVER: ReadonlySet<string> = new Set(["account-detail-already-set"]);

/** GraphQL error codes a case is meant to provoke (everything else fails the capture). */
export const EXPECTED_GRAPHQL_CODES: Readonly<Record<string, readonly string[]>> = {
  "account-detail-already-set": ["USERNAME_ALREADY_SET"],
  // flow B results: unlinked elsewhere meanwhile (409) and a temporary outage (503) of the next write
  "links-gone": ["LINK_ALREADY_UNLINKED"],
  "links-detail-save-failed": ["TEMPORARILY_UNAVAILABLE"],
  "links-confirm-outage": ["TEMPORARILY_UNAVAILABLE"],
  // the first read of the list fails (503 of the next read)
  "links-load-failed": ["TEMPORARILY_UNAVAILABLE"],
};

/** Cases whose screen is meant to show a role="alert" message (every other case fails the capture on a visible alert). */
export const EXPECTED_ALERTS: ReadonlySet<string> = new Set(["links-gone", "links-confirm-outage", "links-load-failed", "login-code-limited", "login-code-retry", "login-second-recovery-low", "accounts-recovery-low"]);

/** The one failing request a case is meant to provoke (everything else >= 400 fails the capture). */
export const EXPECTED_HTTP_FAILURES: Readonly<Record<string, { readonly path: string; readonly status: number }>> = {
  "login-code-retry": { path: "/auth/login/code/verify", status: 503 },
};

/** Serializable inventory shared by the current driver for both Git revisions. */
export const SCREEN_CASES = routes.flatMap((route) => viewports.map((viewport) => ({
  ...route,
  viewport,
  filename: `${route.app}-${route.id}-${viewport.name}.png`,
})));

export type ScreenCase = typeof SCREEN_CASES[number];
