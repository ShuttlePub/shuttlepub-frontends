import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createBooskiffClient } from "../../../booskiff-web/bff/booskiff/real.ts";
import { startBooskiffStub } from "./booskiff-stub.ts";
import { CONSENT_CASES, CONSENT_PATH } from "./consent-cases.ts";
import { LINK_CONSENT_TEXT, formatText, placeText } from "../../../../packages/auth-core/src/link-consent-text.ts";
import { EXPECTED_ALERTS, EXPECTED_GRAPHQL_CODES, EXPECTED_HTTP_FAILURES, FIXED_TIME, SCREEN_CASES, type ScreenFeature } from "./cases.ts";
import {
  captureSide,
  EMUMET_NOT_FOUND_PROBE_PATHS,
  EMUMET_WEBHOOK_PROBE_SCENARIO,
  expectedDocumentStatus,
  featuresFromEmumetScenarioProbe,
  featuresFromEmumetAuthProbe,
  featuresFromEmumetSignupProbe,
  featuresFromEmumetConsentProbe,
  featuresFromEmumetConsentV9Probe,
  featuresFromEmumetLinksProbe,
  featuresFromEmumetNotFoundProbe,
  featuresInEmumetHtml,
  featuresInShuttlePubHtml,
  isExpectedDocumentNotFound,
  isExpectedDocumentNotFoundConsole,
  selectCases,
  type ObservedResponse,
} from "./features.ts";
import { AVATAR_SVG, BANNER_SVG, BILLING, FILES, FOLDERS, localImage } from "./fixtures.ts";
import { appExists, stopChild } from "./servers.ts";
import { isRegistrationGateScenario } from "../../../emumet-web/bff/emumet/registration-gate-scenarios.ts";
import { isLinksScenario } from "../../../emumet-web/bff/emumet/profile-links-scenarios.ts";
import { parseAuthScenario } from "../../../emumet-web/bff/emumet/auth-scenarios.ts";

test("screen inventory covers every app and state at desktop/mobile sizes with safe unique filenames", () => {
  // Given / When
  const names = SCREEN_CASES.map((item) => item.filename);
  // Then
  expect(new Set(names).size).toBe(SCREEN_CASES.length);
  expect(SCREEN_CASES).toHaveLength(352);
  for (const item of SCREEN_CASES) {
    expect(item.filename).toMatch(/^(Booskiff|Emumet|ShuttlePub)-[A-Za-z0-9-]+\.png$/);
    expect(item.path).toMatch(/^\/(?!\/)/);
    expect(SCREEN_CASES.filter((other) => other.app === item.app && other.id === item.id)
      .map((other) => other.viewport.name)).toEqual(["desktop", "mobile"]);
  }
  for (const app of ["Booskiff", "Emumet"]) {
    expect(SCREEN_CASES.filter((item) => item.app === app && item.id === "login")
      .every((item) => !item.authenticated)).toBe(true);
  }
});

test("Emumet registration gate admin cases select an existing mock scenario at both widths", () => {
  // Given
  const admin = SCREEN_CASES.filter((item) => item.app === "Emumet" && item.id.startsWith("admin-"));
  // When / Then
  expect(admin).toHaveLength(52);
  for (const item of admin) {
    // The signed-out 404 is the only admin case without a session.
    expect(item.authenticated).toBe(item.id !== "admin-not-found-signed-out");
    expect(item.path).toMatch(/^\/admin\/(registration|webhook)$/);
    expect("scenario" in item && isRegistrationGateScenario(item.scenario)).toBe(true);
  }
  expect(SCREEN_CASES.filter((item) => item.app === "Emumet" && !item.id.startsWith("admin-")).every((item) => !("scenario" in item))).toBe(true);
  expect(isRegistrationGateScenario("default")).toBe(true);
});

test("E15x Webhook destination cases are skipped only on a baseline whose mock lacks their scenarios", () => {
  // Given
  const webhook = SCREEN_CASES.filter((item) => "requires" in item && item.requires === "emumet-webhook-endpoints");
  // When / Then
  expect(webhook).toHaveLength(12);
  expect(isRegistrationGateScenario(EMUMET_WEBHOOK_PROBE_SCENARIO)).toBe(true);
  expect([...featuresFromEmumetScenarioProbe(204)]).toEqual(["emumet-webhook-endpoints"]);
  expect(featuresFromEmumetScenarioProbe(400).size).toBe(0);
  expect(selectCases(webhook, featuresFromEmumetScenarioProbe(400), "baseline").skipped).toHaveLength(12);
  expect(() => selectCases(webhook, featuresFromEmumetScenarioProbe(400), "branch")).toThrow();
});

test("ShuttlePub cases cover the SNS shell, quick reactions and login at both widths", () => {
  const cases = SCREEN_CASES.filter((item) => item.app === "ShuttlePub");
  expect([...new Set(cases.map((item) => item.id))].sort()).toEqual([
    "compose", "compose-visibility",
    "domain-blocked-sheet", "domain-post-hidden", "domain-post-menu", "domain-post-revealed-block", "domain-quote-hidden", "domain-quote-revealed",
    "domain-replies", "domain-user-hidden", "domain-user-list-hidden", "domain-user-revealed",
    "home", "home-session-expired", "home-signed-out",
    "login", "login-denied", "login-failed", "mute-block-account-unblock", "mute-block-accounts", "mute-block-block-dialog", "mute-block-domains",
    "not-found", "post-detail", "profile-menu",
    "reaction-detail", "reaction-picker", "reaction-picker-no-favorites", "reaction-remote", "reaction-remote-picker", "reaction-settings-menu", "reaction-undo",
    "search-author", "search-empty", "search-interrupted", "search-results", "search-suggest", "settings",
  ]);
  expect(cases.every((item) => !item.authenticated)).toBe(true);
  for (const item of cases) {
    const required = "requires" in item ? item.requires : undefined;
    const viewer = "viewer" in item ? item.viewer : undefined;
    if (["home", "not-found"].includes(item.id)) expect(required).toBeUndefined();
    else expect(required).toBe(viewer ? "sns-login" : item.id.startsWith("reaction-remote") ? "remote-emoji" : item.id.startsWith("reaction-") ? "quick-reaction"
      : item.id.startsWith("search-") ? "note-search" : item.id.startsWith("mute-block-") ? "mute-block-settings" : item.id.startsWith("domain-") ? "domain-content" : "sns-shell");
    // Only login states use the real-mode BFF without a session / with a stale one.
    expect(viewer === undefined).toBe(!/^(login|home-signed-out|home-session-expired)/.test(item.id));
  }
  expect(cases.filter((item) => "viewer" in item && item.viewer === "session-expired").map((item) => item.id))
    .toEqual(["home-session-expired", "home-session-expired"]);
});

test("only the baseline side may skip cases whose screen feature is missing", () => {
  const shuttlePub = SCREEN_CASES.filter((item) => item.app === "ShuttlePub");
  const placeholderHtml = '<main id="app"><h1>ShuttlePub</h1><template-state></template-state></main>';
  const shellHtml = '<main id="app" lang="ja"><div class="sp-app" data-testid="app-shell"></div></main>';
  const reactionHtml = '<div class="sp-reaction-layer" data-remote-emoji="reuse"></div>';
  const oldReactionHtml = '<div class="sp-reaction-layer"></div>';
  const loginHtml = '<div class="sp-page sp-page-login" data-testid="login-page"></div>';
  const muteBlockHtml = '<div data-testid="mute-block"></div>';
  const domainHtml = '<div data-testid="user-page" data-state="loading"></div>';
  const searchHtml = '<div class="sp-page sp-page-search" data-testid="search"></div>';
  const withLogin = featuresInShuttlePubHtml(shellHtml + loginHtml + muteBlockHtml + domainHtml + searchHtml);
  const withReaction = featuresInShuttlePubHtml(shellHtml + reactionHtml + muteBlockHtml + domainHtml + searchHtml);
  const allFeatures = featuresInShuttlePubHtml(shellHtml + reactionHtml + loginHtml + muteBlockHtml + domainHtml + searchHtml);
  const withoutMuteBlock = featuresInShuttlePubHtml(shellHtml + reactionHtml + loginHtml + domainHtml + searchHtml);
  const withoutDomain = featuresInShuttlePubHtml(shellHtml + reactionHtml + loginHtml + muteBlockHtml + searchHtml);
  const withoutSearch = featuresInShuttlePubHtml(shellHtml + reactionHtml + loginHtml + muteBlockHtml + domainHtml);
  expect(featuresInShuttlePubHtml(placeholderHtml).size).toBe(0);
  expect([...featuresInShuttlePubHtml(shellHtml)]).toEqual(["sns-shell"]);
  expect([...withLogin].sort()).toEqual(["domain-content", "mute-block-settings", "note-search", "sns-login", "sns-shell"]);
  expect([...withReaction].sort()).toEqual(["domain-content", "mute-block-settings", "note-search", "quick-reaction", "remote-emoji", "sns-shell"]);
  // A baseline with the quick reaction UI but without D09 skips exactly the 4 remote emoji screens.
  const withoutRemote = featuresInShuttlePubHtml(shellHtml + oldReactionHtml + loginHtml + muteBlockHtml + domainHtml + searchHtml);
  expect(selectCases(shuttlePub, withoutRemote, "baseline").skipped.map((item) => item.id).sort())
    .toEqual(["reaction-remote", "reaction-remote", "reaction-remote-picker", "reaction-remote-picker"]);
  expect(() => selectCases(shuttlePub, withoutRemote, "branch")).toThrow(/remote-emoji/);
  const baseline = selectCases(shuttlePub, featuresInShuttlePubHtml(placeholderHtml), "baseline");
  expect(baseline.capture.map((item) => item.id).sort()).toEqual(["home", "home", "not-found", "not-found"]);
  expect(baseline.skipped).toHaveLength(shuttlePub.length - 4);
  // Feature combinations must not silently drop either concurrent UI's cases.
  const shellOnly = selectCases(shuttlePub, featuresInShuttlePubHtml(shellHtml), "baseline");
  expect(shellOnly.skipped).toHaveLength(62);
  expect(selectCases(shuttlePub, withLogin, "baseline").skipped.every((item) => item.id.startsWith("reaction-"))).toBe(true);
  expect(selectCases(shuttlePub, withLogin, "baseline").skipped).toHaveLength(14);
  expect(selectCases(shuttlePub, withReaction, "baseline").skipped.every((item) => "requires" in item && item.requires === "sns-login")).toBe(true);
  expect(selectCases(shuttlePub, withReaction, "baseline").skipped).toHaveLength(10);
  expect(() => selectCases(shuttlePub, featuresInShuttlePubHtml(placeholderHtml), "branch")).toThrow(/sns-shell/);
  expect(() => selectCases(shuttlePub, withLogin, "branch")).toThrow(/quick-reaction/);
  expect(() => selectCases(shuttlePub, withReaction, "branch")).toThrow(/sns-login/);
  expect(selectCases(shuttlePub, allFeatures, "branch")).toEqual({ capture: shuttlePub, skipped: [] });
  // A baseline without the mute/block page skips exactly its 8 cases; the branch must have it.
  const noMuteBlock = selectCases(shuttlePub, withoutMuteBlock, "baseline").skipped;
  expect(noMuteBlock.map((item) => item.id).every((id) => id.startsWith("mute-block-"))).toBe(true);
  expect(noMuteBlock).toHaveLength(8);
  expect(() => selectCases(shuttlePub, withoutMuteBlock, "branch")).toThrow(/mute-block-settings/);
  // A baseline without the D08 post screens (main before this change) skips exactly their 20.
  const noDomain = selectCases(shuttlePub, withoutDomain, "baseline").skipped;
  expect(noDomain.map((item) => item.id).every((id) => id.startsWith("domain-"))).toBe(true);
  expect(noDomain).toHaveLength(20);
  expect(() => selectCases(shuttlePub, withoutDomain, "branch")).toThrow(/domain-content/);
  // A baseline serving the placeholder on /search (main before D04) skips exactly the 10 search screens.
  const noSearch = selectCases(shuttlePub, withoutSearch, "baseline").skipped;
  expect(noSearch.map((item) => item.id).every((id) => id.startsWith("search-"))).toBe(true);
  expect(noSearch).toHaveLength(10);
  expect(() => selectCases(shuttlePub, withoutSearch, "branch")).toThrow(/note-search/);
  expect(featuresInShuttlePubHtml('<main><p data-testid="placeholder"></p><input data-testid="search-input"></main>').has("note-search")).toBe(false);
  expect(captureSide(undefined)).toBe("branch");
  expect(captureSide("baseline")).toBe("baseline");
  expect(() => captureSide("main")).toThrow();
});

test("mail code login cases are signed-out /login screens that a baseline without the mock endpoint skips", () => {
  const login = SCREEN_CASES.filter((item) => "requires" in item && item.requires === "emumet-code-login");
  expect(login).toHaveLength(14);
  for (const item of login) {
    expect(item.app).toBe("Emumet");
    expect(item.path).toBe("/login");
    expect(item.authenticated).toBe(false);
    expect("authScenario" in item && parseAuthScenario(item.authScenario) !== null).toBe(true);
  }
  const ids = new Set<string>(SCREEN_CASES.map((item) => item.id));
  for (const id of [...EXPECTED_ALERTS, ...Object.keys(EXPECTED_HTTP_FAILURES)].filter((key) => key.startsWith("login-"))) expect(ids.has(id)).toBe(true);
  expect([...featuresFromEmumetAuthProbe(204)]).toEqual(["emumet-code-login"]);
  expect(featuresFromEmumetAuthProbe(404).size).toBe(0);
  expect(selectCases(login, featuresFromEmumetAuthProbe(404), "baseline").skipped).toHaveLength(14);
  expect(() => selectCases(login, featuresFromEmumetAuthProbe(404), "branch")).toThrow(/emumet-code-login/);
});

test("username screens are Emumet-only added coverage that a baseline without the username UI skips", () => {
  // Given
  // (the E15x Webhook and the link consent / management cases depend on their own features, checked in their own tests)
  const emumet = SCREEN_CASES.filter((item) => item.app === "Emumet" && !("requires" in item && (item.requires === "emumet-webhook-endpoints" || item.requires === "emumet-link-consent" || item.requires === "emumet-link-consent-v9" || item.requires === "emumet-link-management" || item.requires === "emumet-not-found-404" || item.requires === "emumet-code-login" || item.requires === "emumet-signup")));
  const oldHtml = '<main id="app"><div class="space-y-8"><h1>New Account</h1></div></main>';
  const newHtml = '<main id="app"><dialog data-username-dialog="true" data-step="input"></dialog></main>';
  // When
  const baseline = selectCases(emumet, featuresInEmumetHtml(oldHtml), "baseline");
  // Then
  expect(featuresInEmumetHtml(oldHtml).size).toBe(0);
  expect([...featuresInEmumetHtml(newHtml)]).toEqual(["emumet-username-ui"]);
  expect(baseline.skipped.length).toBe(24);
  expect(baseline.skipped.every((item) => item.authenticated)).toBe(true);
  expect(baseline.capture.map((item) => item.id)).toContain("account-new");
  expect(() => selectCases(emumet, featuresInEmumetHtml(oldHtml), "branch")).toThrow(/emumet-username-ui/);
  expect(selectCases(emumet, featuresInEmumetHtml(newHtml), "branch").skipped).toEqual([]);
});

const emumetCase = (id: string) => SCREEN_CASES.find((item) => item.app === "Emumet" && item.id === id)!;
const NOT_FOUND_404 = new Set<ScreenFeature>(["emumet-not-found-404"]);

test("the Emumet 404 feature needs two 404s from cookie-less GETs (a path that is not a Route and /admin)", () => {
  expect(EMUMET_NOT_FOUND_PROBE_PATHS).toEqual({ unknown: "/visual-route-not-found", admin: "/admin" });
  expect([...featuresFromEmumetNotFoundProbe(404, 404)]).toEqual(["emumet-not-found-404"]);
  // A baseline answers its 200 page for both; one 404 alone is not the feature.
  for (const [unknown, admin] of [[200, 200], [404, 200], [200, 404], [500, 404], [404, 302]] as const) {
    expect(featuresFromEmumetNotFoundProbe(unknown, admin).size).toBe(0);
  }
});

test("HTTP 404 is expected only for the Emumet 404 cases, and only where the feature exists (always 200 for every other case)", () => {
  const withStatus = SCREEN_CASES.filter((item) => "documentStatus" in item);
  // The Emumet 404 page and the admin 404 for a non-admin exist on a baseline too; the signed-out one is new.
  expect([...new Set(withStatus.map((item) => `${item.app}/${item.id}`))].sort())
    .toEqual(["Emumet/admin-not-found-for-member", "Emumet/admin-not-found-signed-out", "Emumet/not-found"]);
  expect(withStatus.every((item) => item.app === "Emumet")).toBe(true);
  for (const id of ["not-found", "admin-not-found-for-member", "admin-not-found-signed-out"]) {
    const item = emumetCase(id);
    expect(expectedDocumentStatus(item, NOT_FOUND_404, "branch")).toBe(404);
    expect(expectedDocumentStatus(item, NOT_FOUND_404, "baseline")).toBe(404);
  }
  // The cases that exist on a baseline are still captured there, with the status the baseline serves (the old 200 page).
  for (const id of ["not-found", "admin-not-found-for-member"]) {
    const item = emumetCase(id);
    expect("requires" in item).toBe(false);
    expect(expectedDocumentStatus(item, new Set(), "baseline")).toBe(200);
    expect(selectCases([item], new Set(), "baseline").skipped).toEqual([]);
    // A branch that lacks the 404 does not pass by being served the old page.
    expect(() => expectedDocumentStatus(item, new Set(), "branch")).toThrow(/emumet-not-found-404/);
  }
  // The new case is skipped on a baseline (reported as New) and must exist on the branch.
  const signedOut = emumetCase("admin-not-found-signed-out");
  expect("requires" in signedOut && signedOut.requires).toBe("emumet-not-found-404");
  expect(signedOut.authenticated).toBe(false);
  expect(selectCases([signedOut], new Set(), "baseline").skipped).toHaveLength(1);
  expect(() => selectCases([signedOut], new Set(), "branch")).toThrow(/emumet-not-found-404/);
  // Everything else answers 200, whatever the checkout (Booskiff and ShuttlePub not-found included).
  for (const item of SCREEN_CASES.filter((entry) => !("documentStatus" in entry))) {
    for (const features of [new Set<ScreenFeature>(), NOT_FOUND_404]) {
      for (const side of ["branch", "baseline"] as const) expect(expectedDocumentStatus(item, features, side)).toBe(200);
    }
  }
  expect(SCREEN_CASES.filter((item) => item.id === "not-found" && item.app !== "Emumet").every((item) => !("documentStatus" in item))).toBe(true);
});

test("a 404 is not a failure only for the main document of a case that expects 404", () => {
  const server = "http://localhost:3001";
  const member = emumetCase("admin-not-found-for-member");
  const documentResponse: ObservedResponse = { status: 404, url: `${server}${member.path}`, isMainFrame: true, isNavigation: true, resourceType: "document" };
  expect(isExpectedDocumentNotFound(member, server, 404, documentResponse)).toBe(true);
  // The old (200) page on a baseline is not an exception, and a case without documentStatus never expects 404.
  expect(isExpectedDocumentNotFound(member, server, 200, documentResponse)).toBe(false);
  expect(isExpectedDocumentNotFound(emumetCase("settings"), server, 200, { ...documentResponse, url: `${server}/settings` })).toBe(false);
  expect(isExpectedDocumentNotFound(emumetCase("settings"), server, 200, documentResponse)).toBe(false);
  // Anything but the main document of the case stays a failure.
  for (const other of [
    { isMainFrame: false },
    { isNavigation: false },
    { resourceType: "fetch" },
    { resourceType: "script" },
    { url: `${server}/app.js` },
    { url: `${server}/graphql` },
    { url: `${server}/admin/registration/x` },
    { url: `${server}${member.path}?x=1` },
    { url: `http://localhost:3002${member.path}` },
    { status: 403 },
    { status: 500 },
    { status: 200 },
  ] satisfies Partial<ObservedResponse>[]) {
    expect(isExpectedDocumentNotFound(member, server, 404, { ...documentResponse, ...other })).toBe(false);
  }
  // Chromium's console line for the same 404 at the same URL.
  const consoleLine = { url: `${server}${member.path}`, text: "Failed to load resource: the server responded with a status of 404 (Not Found)" };
  expect(isExpectedDocumentNotFoundConsole(member, server, 404, consoleLine)).toBe(true);
  expect(isExpectedDocumentNotFoundConsole(member, server, 200, consoleLine)).toBe(false);
  expect(isExpectedDocumentNotFoundConsole(emumetCase("settings"), server, 200, consoleLine)).toBe(false);
  expect(isExpectedDocumentNotFoundConsole(member, server, 404, { ...consoleLine, url: `${server}/app.js` })).toBe(false);
  expect(isExpectedDocumentNotFoundConsole(member, server, 404, { ...consoleLine, text: "Failed to load resource: the server responded with a status of 500 (Internal Server Error)" })).toBe(false);
  expect(isExpectedDocumentNotFoundConsole(member, server, 404, { ...consoleLine, text: "Uncaught TypeError: 404" })).toBe(false);
});

test("app availability distinguishes a missing app directory from an existing app", async () => {
  // Given
  const scratch = await mkdtemp(resolve(tmpdir(), "visual-baseline-test-"));
  try {
    // When / Then
    expect(await appExists(scratch, "ShuttlePub")).toBe(false);
    await mkdir(resolve(scratch, "apps", "shuttlepub-web"), { recursive: true });
    expect(await appExists(scratch, "ShuttlePub")).toBe(true);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("HTTP fixtures satisfy the production Booskiff REST client mappings and folder filtering", async () => {
  // Given
  const stub = startBooskiffStub();
  const client = createBooskiffClient({ coreApiUrl: stub.url }, "test-bearer");
  try {
    // When / Then: use the production wire decoder, not the stub's own types.
    expect(await client.listFiles()).toEqual(FILES);
    expect(await client.listFiles("folder-projects")).toEqual(FILES.slice(0, 2));
    expect(await client.listFiles("folder-archive")).toEqual([]);
    expect(await client.listFiles(undefined, true)).toEqual([FILES[2]]);
    expect(await client.getFile("file-design")).toEqual(FILES[0]);
    expect(await client.listFolders()).toEqual(FOLDERS);
    expect(await client.listFolders(undefined, true)).toEqual(FOLDERS);
    expect(await client.listFolders("folder-projects")).toEqual([]);
    expect(await client.getFolder("folder-projects")).toEqual(FOLDERS[0]);
    expect(await client.billingStatus()).toEqual(BILLING);
    expect(stub.unexpectedRequests).toEqual([]);
  } finally { stub.stop(); }
});

test("empty state clears folders, files and usage and resets without persisting between screenshots", async () => {
  // Given
  const stub = startBooskiffStub();
  const client = createBooskiffClient({ coreApiUrl: stub.url }, "test-bearer");
  try {
    // When
    stub.setState("empty");
    // Then
    expect(await client.listFiles()).toEqual([]);
    expect(await client.listFolders()).toEqual([]);
    expect(await client.billingStatus()).toEqual({ ...BILLING, usedBytes: 0 });
    stub.setState("populated");
    expect(await client.listFiles()).toEqual(FILES);
    expect(stub.unexpectedRequests).toEqual([]);
  } finally { stub.stop(); }
});

test("stub records missing authentication and unexpected writes as capture failures", async () => {
  // Given
  const stub = startBooskiffStub();
  try {
    // When
    const anonymous = await fetch(`${stub.url}/v1/files`);
    const mutation = await fetch(`${stub.url}/v1/folders`, {
      method: "POST", headers: { authorization: "Bearer test-bearer" }, body: "{}",
    });
    // Then
    expect(anonymous.status).toBe(401);
    expect(mutation.status).toBe(501);
    expect(stub.unexpectedRequests).toEqual(["Missing bearer token: GET /v1/files", "POST /v1/folders"]);
  } finally { stub.stop(); }
});

test("external image substitution only serves the built-in mock image URLs", () => {
  // Given / When / Then
  expect(localImage("https://api.dicebear.com/9.x/thumbs/svg?seed=alice")).toBe(AVATAR_SVG);
  expect(localImage("https://picsum.photos/seed/alice/800/200")).toBe(BANNER_SVG);
  for (const url of [
    "https://api.dicebear.com.evil.test/9.x/thumbs/svg?seed=alice",
    "https://api.dicebear.com/9.x/thumbs/svg?seed=unknown",
    "https://api.dicebear.com/9.x/thumbs/svg?seed=alice&other=true",
    "https://picsum.photos/seed/random/800/200",
    "https://example.com/image.png",
  ]) expect(localImage(url)).toBeUndefined();
});

test("server preload fixes default dates while retaining parsing and live timers", async () => {
  // Given
  const scratch = await mkdtemp(resolve(tmpdir(), "visual-preload-test-"));
  const child = Bun.spawn([process.execPath, "--preload", resolve(import.meta.dir, "server-preload.ts"), "--eval", `
    const start = performance.now();
    await Bun.sleep(20);
    console.log(JSON.stringify({ now: Date.now(), date: new Date().toISOString(), explicit: new Date("2020-01-01").toISOString(), elapsed: performance.now() > start }));
  `], {
    env: { ...process.env, VISUAL_CORE_ORIGIN: "http://127.0.0.1:1", VISUAL_NETWORK_LOG: resolve(scratch, "network.jsonl") },
    stdout: "pipe", stderr: "pipe",
  });
  try {
    // When
    const result = JSON.parse(await new Response(child.stdout).text());
    // Then
    expect(await child.exited).toBe(0);
    expect(result).toEqual({ now: Date.parse(FIXED_TIME), date: FIXED_TIME, explicit: "2020-01-01T00:00:00.000Z", elapsed: true });
  } finally {
    await stopChild(child);
    await rm(scratch, { recursive: true, force: true });
  }
});

test("server preload blocks other origins and redirects and records swallowed fetch failures", async () => {
  // Given
  const scratch = await mkdtemp(resolve(tmpdir(), "visual-fetch-test-"));
  const networkLog = resolve(scratch, "network.jsonl");
  let deniedRequests = 0;
  const denied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { deniedRequests++; return new Response("live data"); } });
  const deniedURL = `http://127.0.0.1:${denied.port}`;
  const allowed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) =>
    new URL(req.url).pathname === "/redirect" ? Response.redirect(deniedURL) : Response.json({ fixture: true }),
  });
  const allowedURL = `http://127.0.0.1:${allowed.port}`;
  const child = Bun.spawn([process.execPath, "--preload", resolve(import.meta.dir, "server-preload.ts"), "--eval", `
    console.log(JSON.stringify(await (await fetch(${JSON.stringify(allowedURL)})).json()));
    try { await fetch(${JSON.stringify(deniedURL)}); } catch {}
    try { await fetch(${JSON.stringify(`${allowedURL}/redirect`)}); } catch {}
  `], { env: { ...process.env, VISUAL_CORE_ORIGIN: allowedURL, VISUAL_NETWORK_LOG: networkLog }, stdout: "pipe", stderr: "pipe" });
  try {
    // When
    const result = JSON.parse(await new Response(child.stdout).text());
    // Then
    expect(await child.exited).toBe(0);
    expect(result).toEqual({ fixture: true });
    expect(deniedRequests).toBe(0);
    const violations = (await readFile(networkLog, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(violations).toHaveLength(2);
    expect(violations[0]).toBe(`Unexpected server fetch: ${deniedURL}/`);
    expect(violations[1]).toContain(`Failed server fetch: ${allowedURL}/redirect`);
  } finally {
    await stopChild(child);
    denied.stop(true);
    allowed.stop(true);
    await rm(scratch, { recursive: true, force: true });
  }
});

test("cleanup kills a server that ignores SIGTERM after a bounded grace period", async () => {
  // Given
  const child = Bun.spawn([process.execPath, "--eval", `
    process.on("SIGTERM", () => {});
    console.log("ready");
    setInterval(() => {}, 1000);
  `], { stdout: "pipe", stderr: "pipe" });
  const reader = child.stdout.getReader();
  try {
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("ready");
    // When
    const started = performance.now();
    await stopChild(child, 100);
    // Then
    expect(child.signalCode).toBe("SIGKILL");
    expect(performance.now() - started).toBeLessThan(2000);
  } finally {
    reader.releaseLock();
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
  }
});

test("link consent cases (flow A) are plain-HTML BFF screens a baseline without the mock endpoint skips", () => {
  // Given
  const consent = SCREEN_CASES.filter((item) => "requires" in item && (item.requires === "emumet-link-consent" || item.requires === "emumet-link-consent-v9"));
  const base = SCREEN_CASES.filter((item) => "requires" in item && item.requires === "emumet-link-consent");
  // When / Then
  expect(consent).toHaveLength(CONSENT_CASES.length * 2);
  expect(CONSENT_CASES).toHaveLength(47);
  expect(consent).toHaveLength(94);
  for (const item of consent) {
    expect(item.app).toBe("Emumet");
    expect(item.authenticated).toBe(false);
    expect(item.path).toBe(CONSENT_PATH);
    expect(item.id).toMatch(/^link-consent-/);
  }
  expect([...featuresFromEmumetConsentProbe(204)]).toEqual(["emumet-link-consent"]);
  expect(featuresFromEmumetConsentProbe(404).size).toBe(0);
  expect(featuresFromEmumetConsentProbe(200).size).toBe(0);
  expect(selectCases(base, featuresFromEmumetConsentProbe(404), "baseline").skipped).toHaveLength(base.length);
  expect(() => selectCases(base, featuresFromEmumetConsentProbe(404), "branch")).toThrow(/emumet-link-consent/);
});

test("mock v9 link consent cases are gated by their own probe: only exactly 204 counts, and a baseline skips just those", () => {
  // Given
  const consent = SCREEN_CASES.filter((item) => "requires" in item && (item.requires === "emumet-link-consent" || item.requires === "emumet-link-consent-v9"));
  const v9 = consent.filter((item) => "requires" in item && item.requires === "emumet-link-consent-v9");
  const baselineFeatures = featuresFromEmumetConsentProbe(204);
  const branchFeatures = new Set([...baselineFeatures, ...featuresFromEmumetConsentV9Probe(204)]);
  // When
  const baseline = selectCases(consent, baselineFeatures, "baseline");
  // Then
  expect([...featuresFromEmumetConsentV9Probe(204)]).toEqual(["emumet-link-consent-v9"]);
  for (const status of [200, 400, 404]) expect(featuresFromEmumetConsentV9Probe(status).size).toBe(0);
  expect(v9).toHaveLength(26);
  expect(baseline.skipped).toEqual(v9);
  expect(baseline.capture).toHaveLength(68);
  expect(selectCases(consent, branchFeatures, "branch").skipped).toEqual([]);
  expect(() => selectCases(consent, baselineFeatures, "branch")).toThrow(/emumet-link-consent-v9/);
});

test("every link consent case that needs something main does not have requires the v9 feature (the baseline driver runs the branch's steps against main's mock and view)", () => {
  // Given
  const T = LINK_CONSENT_TEXT.ja;
  const restartTitles = ["Rat Town", null, "Rat Town Community Bulletin Board and Archive Service"].map((name) => formatText(T.restartTitle, { place: placeText("ja", name) }));
  const v9Texts = [T.includePrivateHelp, formatText(T.committedBody, { name: "turtton" }), ...restartTitles];
  const v9Fixtures = ["reasons", "reasons-many", "blocked-many", "long-name"];
  const v9Steps = ["private-term", "private-focus"];
  // When
  const needsV9 = CONSENT_CASES.filter((item) => {
    const scenario = item.scenario as { readonly fixture?: string; readonly post?: string };
    return (scenario.fixture !== undefined && v9Fixtures.includes(scenario.fixture))
      || scenario.post === "restart-home"
      || (item.steps as readonly string[]).some((step) => v9Steps.includes(step))
      || v9Texts.includes(item.expect);
  });
  // Then
  expect(needsV9.length).toBeGreaterThan(0);
  for (const item of needsV9) expect("requires" in item ? item.requires : undefined).toBe("emumet-link-consent-v9");
  expect(CONSENT_CASES.filter((item) => "requires" in item)).toHaveLength(13);
  expect(needsV9).toHaveLength(13);
  // the expected texts come from the translation table, never from a literal copy of the template
  for (const item of CONSENT_CASES) expect(item.expect).not.toMatch(/\{(place|name|n|host|service|term)\}/);
});

test("link management cases (flow B) are account detail screens with a known mock scenario that a baseline without the endpoint skips", () => {
  // Given
  const links = SCREEN_CASES.filter((item) => "requires" in item && item.requires === "emumet-link-management");
  // When / Then
  expect(links).toHaveLength(52);
  for (const item of links) {
    expect(item.app).toBe("Emumet");
    expect(item.authenticated).toBe(true);
    expect(item.path).toBe("/accounts/acc_01");
    expect(item.id).toMatch(/^links-/);
    expect("linksScenario" in item && isLinksScenario(item.linksScenario)).toBe(true);
  }
  expect(isLinksScenario("default")).toBe(true);
  // every case outside flow B starts from the default scenario (no links)
  expect(SCREEN_CASES.filter((item) => !item.id.startsWith("links-")).every((item) => !("linksScenario" in item))).toBe(true);
  const ids = new Set<string>(links.map((item) => item.id));
  for (const id of [...EXPECTED_ALERTS, ...Object.keys(EXPECTED_GRAPHQL_CODES)].filter((key) => key.startsWith("links-"))) expect(ids.has(id)).toBe(true);
  expect([...featuresFromEmumetLinksProbe(204)]).toEqual(["emumet-link-management"]);
  expect(featuresFromEmumetLinksProbe(200).size).toBe(0);
  expect(featuresFromEmumetLinksProbe(400).size).toBe(0);
  expect(selectCases(links, featuresFromEmumetLinksProbe(200), "baseline").skipped).toHaveLength(links.length);
  expect(() => selectCases(links, featuresFromEmumetLinksProbe(200), "branch")).toThrow(/emumet-link-management/);
});

test("link consent cases take their expected texts from the translation table, including the private toggle", () => {
  // Given
  const expected = CONSENT_CASES.map((item) => item.expect);
  // When / Then
  expect(expected).toContain(LINK_CONSENT_TEXT.ja.includePrivateHelp);
});

test("sign-up cases are skipped by a baseline without the /signup route and required on the branch", () => {
  const signup = SCREEN_CASES.filter((item) => "requires" in item && item.requires === "emumet-signup");
  expect(signup).toHaveLength(12);
  for (const item of signup) {
    expect(item.app).toBe("Emumet");
    if ("authScenario" in item) expect(parseAuthScenario(item.authScenario) !== null).toBe(true);
  }
  expect([...featuresFromEmumetSignupProbe(200)]).toEqual(["emumet-signup"]);
  expect(featuresFromEmumetSignupProbe(404).size).toBe(0);
  expect(selectCases(signup, featuresFromEmumetSignupProbe(404), "baseline").skipped).toHaveLength(12);
  expect(() => selectCases(signup, featuresFromEmumetSignupProbe(404), "branch")).toThrow(/emumet-signup/);
});
