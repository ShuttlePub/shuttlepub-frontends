import { readFileSync } from "node:fs";
import { request as playwrightRequest, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import {
  BFF,
  HYDRA_PUBLIC,
  activeKratosSessions,
  addRule,
  authorizeUrl,
  clearRules,
  consentRequestSubject,
  createIdentity,
  entriesOf,
  expireSwitchTickets,
  hydraTokenExchanges,
  kratosWhoami,
  linkCount,
  newLinkClient,
  newPkce,
  proxyLog,
  record,
  resetLog,
  switchTickets,
  type LinkClient,
  type ProxyRule,
  type Pkce,
} from "../support/stack.ts";
import {
  T,
  challengeOf,
  chooseAndAllow,
  finish,
  kratosLogin,
  kratosSessionValue,
  listLinks,
  loginWithForm,
  newUser,
  ownerToken,
  linkOf,
  type User,
} from "../support/world.ts";
import { permitReset } from "../support/permit-reset.ts";

// RE-04 (U8): "別のアカウントでログイン" on the consent screen logs out at once and continues the same consent request (same client,
// same state and PKCE) with another account. Real BFF, Emumet, Hydra v2.3.0 and Kratos; every scenario has its own browser context.

const REDEEM = "/oauth2/consent/link/switch/redeem";
const TICKET = "/oauth2/consent/link/switch/ticket";
const BFF_LOG = "e2e/test-results/bff.log";

type Started = {
  readonly a: User;
  readonly client: LinkClient;
  readonly page: Page;
  readonly context: BrowserContext;
  readonly challenge: string;
  readonly state: string;
  readonly pkce: Pkce;
  readonly authorize: string;
};

/** A is signed in everywhere (Kratos, the SPA) with one Profile and sees the consent screen of a request that carries a state and a PKCE challenge. */
async function startAsA(page: Page, label = "swa"): Promise<Started> {
  const a = await newUser(page, label);
  const client = await newLinkClient();
  const state = `state-${a.username}`;
  const pkce = newPkce();
  const authorize = authorizeUrl(client, { state, pkce });
  await page.goto(authorize);
  await expect(page.locator("#lc-form")).toBeVisible();
  return { a, client, page, context: page.context(), challenge: challengeOf(page.url()), state, pkce, authorize };
}

/** The user B (an own context: B's Kratos session there does not matter to the switch). Returns what the test needs to log in again. */
async function createB(browser: Browser, label = "swb"): Promise<User> {
  const context = await browser.newContext({ locale: "ja-JP" });
  try {
    return await newUser(await context.newPage(), label);
  } finally {
    await context.close();
  }
}

async function pressSwitch(page: Page): Promise<void> {
  await Promise.all([page.waitForURL(/\/login\?/), page.getByRole("button", { name: T.switchAccount }).click()]);
}

async function sessionOf(page: Page): Promise<{ status: number; username: string | null }> {
  const response = await page.request.get(`${BFF}/auth/session`);
  const body = (await response.json().catch(() => null)) as { username?: string } | null;
  return { status: response.status(), username: body?.username ?? null };
}

async function graphqlCode(page: Page): Promise<string | null> {
  const response = await page.request.post(`${BFF}/graphql`, { headers: { Origin: BFF }, data: { query: "{ accounts { items { id name } } }" } });
  const body = (await response.json()) as { errors?: { extensions?: { code?: string } }[] };
  return body.errors?.[0]?.extensions?.code ?? null;
}

async function cookieNames(context: BrowserContext): Promise<string[]> {
  return (await context.cookies()).map((cookie) => cookie.name).sort();
}

async function cookieValue(context: BrowserContext, name: string): Promise<string | null> {
  return (await context.cookies()).find((cookie) => cookie.name === name)?.value ?? null;
}

/** Kratos' answer to the Kratos cookie the page's context holds now. */
async function contextWhoami(page: Page): Promise<number> {
  return (await kratosWhoami(await kratosSessionValue(page.context()))).status;
}

/** Every request of the page to the authorization endpoint of Hydra, by client. */
function watchAuthorize(page: Page): { of: (clientId: string) => URL[] } {
  const seen: URL[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${HYDRA_PUBLIC}/oauth2/auth`)) seen.push(new URL(request.url()));
  });
  return { of: (clientId) => seen.filter((url) => url.searchParams.get("client_id") === clientId) };
}

async function expectFailureScreen(page: Page): Promise<void> {
  await expect(page.locator("h1.title")).toHaveText(T.failTitle);
  await expect(page.locator("#lc-form")).toHaveCount(0);
}

/** The browser is on the consent URL of exactly this challenge (the SPA's own consent request of its authorization passes through here first). */
async function waitForConsentOf(page: Page, challenge: string): Promise<void> {
  await page.waitForURL((url) => url.pathname === "/oauth2/consent" && url.searchParams.get("consent_challenge") === challenge);
}

/** The consent screen of a (new) challenge: B's list, never A's. Returns the challenge. */
async function expectConsentOf(page: Page, own: User, other: User, notChallenge: string): Promise<string> {
  await page.waitForURL((url) => url.pathname === "/oauth2/consent" && url.searchParams.get("consent_challenge") !== notChallenge);
  await expect(page.locator("#lc-form")).toBeVisible();
  const html = await page.content();
  expect(html, "the other account's Profile never appears").not.toContain(other.username);
  expect(html).toContain(own.username);
  return challengeOf(page.url());
}

test.describe("別のアカウントでログイン (RE-04)", () => {
  test("SW-1 切替: 押した時点でログアウトし、B でログインすると同じ接続元の同意が B の新しい challenge で続き、元の state と verifier で確定できる (A は専用の identity)", async ({ page, browser }) => {
    const b = await createB(browser);
    const started = await startAsA(page);
    const { a, client, context, challenge: x, state, pkce } = started;
    try {
      const subjectOfX = await consentRequestSubject(x);
      expect(subjectOfX, "X belongs to A").toBeTruthy();
      // Before: A is signed in at Kratos with exactly one session, which the saved cookie alone proves.
      const aCookie = await kratosSessionValue(context);
      expect(aCookie).toBeTruthy();
      expect(await kratosWhoami(aCookie)).toEqual({ status: 200, identityId: a.identityId });
      expect(await activeKratosSessions(a.identityId)).toBe(1);
      expect((await sessionOf(page)).status).toBe(200);

      const authorize = watchAuthorize(page);
      await pressSwitch(page);

      // After the press: nothing of A is left, at the BFF or at Kratos.
      expect(new URL(page.url()).searchParams.get("return_to")).toBe(`/oauth2/consent?consent_challenge=${x}`);
      expect((await sessionOf(page)).status).toBe(401);
      expect(await contextWhoami(page)).toBe(401);
      expect(await cookieNames(context)).not.toContain("ory_kratos_session");
      expect(await kratosWhoami(aCookie)).toEqual({ status: 401, identityId: null });
      expect(await activeKratosSessions(a.identityId)).toBe(0);
      expect(await cookieNames(context)).toContain("ratcap_switch");
      expect(switchTickets(client.id)).toEqual([{ used: false }]);

      // B logs in: the consent continues with a new challenge Y of B.
      permitReset(b.email);
      await loginWithForm(page, b.email);
      const y = await expectConsentOf(page, b, a, x);
      expect(y).not.toBe(x);
      expect(await consentRequestSubject(y)).toBe(b.identityId);
      expect(await consentRequestSubject(y)).not.toBe(subjectOfX);
      expect(switchTickets(client.id)).toEqual([{ used: true }]);
      expect(await cookieNames(context), "the used ticket's cookie is gone").not.toContain("ratcap_switch");
      for (const url of authorize.of("ratcap-bff")) expect(url.searchParams.getAll("prompt"), "the SPA's own authorization always asks for a login").toEqual(["login"]);
      expect(authorize.of("ratcap-bff").length).toBeGreaterThanOrEqual(1);
      const resumed = authorize.of(client.id).filter((url) => url.searchParams.get("state") === state);
      expect(resumed.length, "the client's own request is resumed once with its own state").toBeGreaterThanOrEqual(1);
      expect(resumed[0]?.searchParams.get("code_challenge")).toBe(pkce.challenge);
      expect(resumed[0]?.searchParams.getAll("prompt")).toEqual(["login"]);

      // The signed-in account everywhere is B.
      expect((await sessionOf(page)).username).toBe(b.email);
      expect((await kratosWhoami(await kratosSessionValue(context))).identityId).toBe(b.identityId);
      // Step 1 of the screen: the account shown on the same row as the switch icon is B's (the account label is the Kratos identity's email), never A's.
      const accountRow = page.locator('[data-step="s1"] .row', { has: page.getByRole("button", { name: T.switchAccount }) });
      await expect(accountRow).toHaveCount(1);
      await expect(accountRow).toContainText(b.email);
      await expect(accountRow).not.toContainText(a.email);
      await expect(page.locator('[data-step="s1"]')).not.toContainText(a.email);
      record("switch:SW-1:step1-account-row", { rowText: ((await accountRow.textContent()) ?? "").trim(), isB: true, hasA: false });
      await page.locator('[data-step="s1"] [data-go="s2"]').click();
      await expect(page.locator("label.pf", { hasText: b.username })).toHaveCount(1);
      const accounts = await page.request.post(`${BFF}/graphql`, { headers: { Origin: BFF }, data: { query: "{ accounts { items { id name } } }" } });
      const names = JSON.stringify(await accounts.json());
      expect(names).toContain(b.username);
      expect(names).not.toContain(a.username);

      // Allowing: the client's state is untouched, its own verifier exchanges the code, and the link belongs to B.
      await chooseAndAllow(page, b.username);
      const tokens = await finish(page, client, "new", { state, verifier: pkce.verifier });
      expect(tokens.claims.sub).toBe(b.identityId);
      expect(linkCount(client.id)).toBe(1);
      const link = linkOf(await listLinks(await ownerToken(page), b.profileNanoid), client);
      expect(link?.status).toBe("active");
      expect((await sessionOf(page)).username).toBe(b.email);
      record("switch:SW-1", { xDifferentFromY: true, ySubjectIsB: true, kratosSessionsOfAAfterPress: 0, prompts: authorize.of("ratcap-bff").map((url) => url.searchParams.getAll("prompt")) });

      // SW-N3: the redeemed X is a terminal state. B gets the failure screen and no redeem is asked; A gets the expired screen.
      await resetLog();
      await page.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(x)}`);
      await expectFailureScreen(page);
      expect(entriesOf(await proxyLog(), "bff", "POST", REDEEM)).toHaveLength(0);
      const other = await browser.newContext({ locale: "ja-JP" });
      try {
        const tab = await other.newPage();
        permitReset(a.email);
        await kratosLogin(tab, a.email);
        await tab.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(x)}`);
        await expect(tab.locator("h1.title")).toHaveText(T.expiredTitle);
        expect(entriesOf(await proxyLog(), "bff", "POST", REDEEM)).toHaveLength(0);
      } finally {
        await other.close();
      }
    } finally {
      client.close();
    }
  });

  test("SW-1 (Kratos だけが A のとき): SPA の session がなくても、同じ結果になる", async ({ page, browser }) => {
    const b = await createB(browser, "swbk");
    const aEmail = `kratos-only-${b.username}@u3-e2e.example`;
    const aId = await createIdentity(aEmail);
    await kratosLogin(page, aEmail);
    const client = await newLinkClient();
    try {
      const state = `state-${b.username}`;
      const pkce = newPkce();
      await page.goto(authorizeUrl(client, { state, pkce }));
      await expect(page.locator("#lc-form")).toBeVisible();
      const x = challengeOf(page.url());
      expect(await activeKratosSessions(aId)).toBe(1);

      await pressSwitch(page);
      expect(await activeKratosSessions(aId)).toBe(0);
      expect(await contextWhoami(page)).toBe(401);
      expect((await sessionOf(page)).status).toBe(401);

      permitReset(b.email);
      await loginWithForm(page, b.email);
      const y = await expectConsentOf(page, b, { username: "no-such-profile", email: aEmail } as User, x);
      expect(await consentRequestSubject(y)).toBe(b.identityId);
      await chooseAndAllow(page, b.username);
      const tokens = await finish(page, client, "new", { state, verifier: pkce.verifier });
      expect(tokens.claims.sub).toBe(b.identityId);
    } finally {
      client.close();
    }
  });

  test("SW-2 / SW-F5 元に戻す・中止: 押した後に何もしなければ A は未ログインのまま。A でログインし直すと X が A で表示され、確定すると元の state と verifier で token を得る。券は未消費", async ({ page }) => {
    const { a, client, challenge: x, state, pkce, context } = await startAsA(page, "swr");
    try {
      await pressSwitch(page);
      // F5: the user does nothing. A is signed out everywhere and the ticket stays unused.
      expect((await sessionOf(page)).status).toBe(401);
      expect(await contextWhoami(page)).toBe(401);
      expect(await graphqlCode(page)).toBe("UNAUTHENTICATED");
      expect(switchTickets(client.id)).toEqual([{ used: false }]);

      // Back to A: the login screen returns to X, which is still A's.
      permitReset(a.email);
      await loginWithForm(page, a.email);
      await waitForConsentOf(page, x);
      expect(challengeOf(page.url())).toBe(x);
      await expect(page.locator("#lc-form")).toBeVisible();
      await expect(page.locator("label.pf", { hasText: a.username })).toHaveCount(1);
      expect(switchTickets(client.id), "A's GET does not redeem").toEqual([{ used: false }]);
      expect((await sessionOf(page)).username).toBe(a.email);

      await chooseAndAllow(page, a.username);
      const tokens = await finish(page, client, "new", { state, verifier: pkce.verifier });
      expect(tokens.claims.sub).toBe(a.identityId);
      expect(linkCount(client.id)).toBe(1);
      expect(await cookieNames(context)).toContain("ratcap_auth_gen");
    } finally {
      client.close();
    }
  });

  test("SW-3 他のタブ: 押す前に開いていたタブを再読み込みすると、ログイン画面になり、GraphQL は UNAUTHENTICATED", async ({ page, context }) => {
    const { client } = await startAsA(page, "swt");
    try {
      const other = await context.newPage();
      await other.goto(`${BFF}/`);
      expect(await graphqlCode(other)).toBeNull();
      await pressSwitch(page);
      await other.reload();
      await other.waitForURL(/\/login/);
      expect(await graphqlCode(other)).toBe("UNAUTHENTICATED");
      expect((await sessionOf(other)).status).toBe(401);
    } finally {
      client.close();
    }
  });

  test("SW-F1 発行の障害: bff 経路の発行を reset すると、ログアウトせず A のまま X に戻る。Set-Cookie はない", async ({ page }) => {
    const { a, client, challenge: x, context } = await startAsA(page, "swf1");
    try {
      const before = await cookieNames(context);
      const sessionBefore = await cookieValue(context, "ratcap_session");
      const kratosBefore = await kratosSessionValue(context);
      await addRule({ listener: "bff", method: "POST", path: TICKET, action: "reset", times: 1 });
      const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/oauth2/consent/switch");
      await page.getByRole("button", { name: T.switchAccount }).click();
      const response = await answered;
      expect(response.status()).toBe(303);
      expect((await response.headersArray()).filter((header) => header.name.toLowerCase() === "set-cookie")).toEqual([]);
      // The login screen sends a signed-in user straight back to the same consent URL: the same challenge, still A's.
      await waitForConsentOf(page, x);
      expect(challengeOf(page.url())).toBe(x);
      await expect(page.locator("#lc-form")).toBeVisible();
      expect(await cookieNames(context)).toEqual(before);
      expect(await cookieValue(context, "ratcap_session")).toBe(sessionBefore);
      expect(await kratosSessionValue(context)).toBe(kratosBefore);
      expect((await sessionOf(page)).username).toBe(a.email);
      expect(await contextWhoami(page)).toBe(200);
      expect(await activeKratosSessions(a.identityId)).toBe(1);
      expect(switchTickets(client.id)).toEqual([]);
      expect(entriesOf(await proxyLog(), "bff", "POST", TICKET).some((entry) => entry.outcome === "reset")).toBe(true);
    } finally {
      await clearRules();
      client.close();
    }
  });

  // ---------------------------------------------------------------- failures after the press

  /**
   * Arms a fault rule when the browser's request of the SPA's callback is seen. The SPA's own authorization (its own consent request, which
   * passes through the BFF and Hydra too) comes first and must not use the rule up; the redirect of the callback to the consent URL of X
   * comes right after the callback (the proxy has no match by query, and a redirect hop cannot be routed). Armed once.
   * The browser cannot be held until the rule is registered, so the returned check (call it after the screen is reached) fails the test, with
   * its own message, when the registration failed or finished after the browser asked for the consent URL of `challenge`.
   */
  function armAtCallback(page: Page, rule: ProxyRule, challenge: string): { registeredInTime: () => Promise<void> } {
    let registration: Promise<number> | null = null;
    let consentAskedAt: number | null = null;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== BFF) return;
      if (registration === null && url.pathname === "/auth/callback") {
        registration = addRule(rule).then(() => Date.now());
        registration.catch(() => undefined);
      } else if (registration !== null && consentAskedAt === null && url.pathname === "/oauth2/consent" && url.searchParams.get("consent_challenge") === challenge) {
        consentAskedAt = Date.now();
      }
    });
    return {
      registeredInTime: async () => {
        expect(registration, "the callback request was seen and the fault rule was being registered").not.toBeNull();
        const registeredAt = await (registration as Promise<number>);
        expect(consentAskedAt, "the browser asked for the consent URL").not.toBeNull();
        expect(registeredAt, "the fault rule was registered before the browser asked for the consent URL").toBeLessThanOrEqual(consentAskedAt as number);
      },
    };
  }

  test("SW-F3a-1 最初の GET の障害 (bff 経路の GET /oauth2/consent の reset): 連携同意の失敗画面 (汎用の 502 ではない)。引換は呼ばれず、B のまま、cookie と券は残り、規則を外して再読み込みすると Y に進む", async ({ page, browser }) => {
    const b = await createB(browser, "swf31");
    const { a, client, challenge: x } = await startAsA(page, "swf31a");
    try {
      const authorize = watchAuthorize(page);
      await resetLog();
      await pressSwitch(page);
      // Several times: the fetch of the BFF repeats a GET when the connection is reset (the rule is removed before the reload).
      const armed = armAtCallback(page, { listener: "bff", method: "GET", path: "/oauth2/consent", action: "reset", times: 10 }, x);
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await waitForConsentOf(page, x);
      await expectFailureScreen(page);
      await armed.registeredInTime();
      await expect(page.locator("body")).not.toContainText(T.restartBody);
      const log = await proxyLog();
      expect(entriesOf(log, "bff", "GET", "/oauth2/consent").some((entry) => entry.outcome === "reset"), "the GET was reset").toBe(true);
      expect(entriesOf(log, "bff", "POST", REDEEM)).toHaveLength(0);
      expect((await sessionOf(page)).username, "still B (A does not come back)").toBe(b.email);
      expect(authorize.of(client.id), "no jump to the client's authorization").toHaveLength(0);
      expect(await cookieNames(page.context())).toContain("ratcap_switch");
      expect(switchTickets(client.id)).toEqual([{ used: false }]);

      await clearRules();
      await page.reload();
      const y = await expectConsentOf(page, b, a, x);
      expect(y).not.toBe(x);
    } finally {
      await clearRules();
      client.close();
    }
  });

  test("SW-F3a-1 最初の GET の障害 (hydra 経路の consent request の GET の reset = Emumet が 5xx): 同じく失敗画面で、規則を外して再読み込みすると Y に進む", async ({ page, browser }) => {
    const b = await createB(browser, "swf32");
    const { a, client, challenge: x } = await startAsA(page, "swf32a");
    try {
      const authorize = watchAuthorize(page);
      await resetLog();
      await pressSwitch(page);
      const armed = armAtCallback(page, { listener: "hydra", method: "GET", path: "/admin/oauth2/auth/requests/consent", action: "reset", times: 1 }, x);
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await waitForConsentOf(page, x);
      await expectFailureScreen(page);
      await armed.registeredInTime();
      const log = await proxyLog();
      expect(entriesOf(log, "bff", "POST", REDEEM)).toHaveLength(0);
      expect(entriesOf(log, "bff", "GET", "/oauth2/consent").some((entry) => (entry.status ?? 0) >= 500), "Emumet answered a 5xx").toBe(true);
      expect((await sessionOf(page)).username).toBe(b.email);
      expect(authorize.of(client.id)).toHaveLength(0);
      expect(await cookieNames(page.context())).toContain("ratcap_switch");
      expect(switchTickets(client.id)).toEqual([{ used: false }]);

      await clearRules();
      await page.reload();
      const y = await expectConsentOf(page, b, a, x);
      expect(y).not.toBe(x);
    } finally {
      await clearRules();
      client.close();
    }
  });

  test("SW-F3a-2 引換 API の障害 (bff 経路の redeem の reset): 失敗画面。B のまま、遷移なし、cookie と券は残り、規則を外して再読み込みすると Y に進む。SW-N4 別の challenge Z では引換を頼まない", async ({ page, browser }) => {
    const b = await createB(browser, "swf33");
    const { a, client, challenge: x, context } = await startAsA(page, "swf33a");
    // Z: another consent request of A's, opened before the press in a second tab (A's Kratos session is revoked by the press).
    const clientZ = await newLinkClient("z");
    const zTab = await context.newPage();
    await zTab.goto(authorizeUrl(clientZ));
    await expect(zTab.locator("#lc-form")).toBeVisible();
    const z = challengeOf(zTab.url());
    try {
      const authorize = watchAuthorize(page);
      await resetLog();
      await pressSwitch(page);
      await addRule({ listener: "bff", method: "POST", path: REDEEM, action: "reset", times: 1 });
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await waitForConsentOf(page, x);
      expect(challengeOf(page.url())).toBe(x);
      await expectFailureScreen(page);
      expect(entriesOf(await proxyLog(), "bff", "POST", REDEEM).map((entry) => entry.outcome)).toEqual(["reset"]);
      expect((await sessionOf(page)).username).toBe(b.email);
      expect(authorize.of(client.id)).toHaveLength(0);
      expect(await cookieNames(context)).toContain("ratcap_switch");
      expect(switchTickets(client.id)).toEqual([{ used: false }]);

      // SW-N4: the ticket is for X. Z is A's too (403 for B) but no redeem is asked for it.
      await page.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(z)}`);
      await expectFailureScreen(page);
      expect(entriesOf(await proxyLog(), "bff", "POST", REDEEM)).toHaveLength(1);

      await clearRules();
      await page.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(x)}`);
      const y = await expectConsentOf(page, b, a, x);
      expect(y).not.toBe(x);
    } finally {
      await clearRules();
      clientZ.close();
      client.close();
    }
  });

  test("SW-F3b 消費後の応答の喪失 (bff 経路の redeem の drop-response): 失敗画面で used_at は入り、再読み込みしても失敗画面のまま。遷移はなく、cookie は消える", async ({ page, browser }) => {
    const b = await createB(browser, "swf34");
    const { client, challenge: x, context } = await startAsA(page, "swf34a");
    try {
      const authorize = watchAuthorize(page);
      await resetLog();
      await pressSwitch(page);
      await addRule({ listener: "bff", method: "POST", path: REDEEM, action: "drop-response", times: 1 });
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await waitForConsentOf(page, x);
      await expectFailureScreen(page);
      expect(switchTickets(client.id), "the ticket was consumed although the answer was lost").toEqual([{ used: true }]);
      expect(await cookieNames(context), "the lost answer keeps the cookie (the BFF cannot know)").toContain("ratcap_switch");

      await page.reload();
      await expectFailureScreen(page);
      expect(challengeOf(page.url())).toBe(x);
      expect(authorize.of(client.id)).toHaveLength(0);
      expect(await cookieNames(context), "the next redeem answers switch_ticket_invalid and the cookie is deleted").not.toContain("ratcap_switch");
      expect(entriesOf(await proxyLog(), "bff", "POST", REDEEM).map((entry) => `${entry.outcome}:${entry.status}:${entry.code}`)).toEqual([
        "response-dropped:200:null",
        "forwarded:409:switch_ticket_invalid",
      ]);
      await page.reload();
      await expectFailureScreen(page);
      expect((await sessionOf(page)).username).toBe(b.email);
    } finally {
      await clearRules();
      client.close();
    }
  });

  test("SW-F3c 券の期限切れ (SQL): 失敗画面になり、cookie は消える", async ({ page, browser }) => {
    const b = await createB(browser, "swf35");
    const { client, challenge: x, context } = await startAsA(page, "swf35a");
    try {
      const authorize = watchAuthorize(page);
      await pressSwitch(page);
      expireSwitchTickets(client.id);
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await waitForConsentOf(page, x);
      await expectFailureScreen(page);
      expect(await cookieNames(context)).not.toContain("ratcap_switch");
      expect(authorize.of(client.id)).toHaveLength(0);
      expect(switchTickets(client.id)).toEqual([{ used: false }]);
    } finally {
      client.close();
    }
  });

  test("SW-F4 B のログインの後の callback の失敗 (error=): /login?error=… で /auth/session は 401 (A は戻らない)。ログインし直すと / に着く", async ({ page, browser }) => {
    const b = await createB(browser, "swf4");
    const { client } = await startAsA(page, "swf4a");
    try {
      await pressSwitch(page);
      // Hydra answers the SPA's authorization with an error: the real start request sets the pending authorization, and its redirect is
      // replaced by the callback of that error with the state of that authorization.
      const isStart = (url: URL): boolean => url.origin === BFF && url.pathname === "/auth/oauth/start";
      await page.route(isStart, async (route) => {
        const started = await route.fetch({ maxRedirects: 0 });
        const state = new URL(started.headers()["location"] as string).searchParams.get("state") as string;
        await route.fulfill({ response: started, status: 302, headers: { ...started.headers(), location: `${BFF}/auth/callback?error=access_denied&state=${encodeURIComponent(state)}` } });
      });
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await page.waitForURL(/\/login\?error=access_denied/);
      expect((await sessionOf(page)).status).toBe(401);
      expect(await graphqlCode(page)).toBe("UNAUTHENTICATED");
      await page.unroute(isStart);
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await page.waitForURL(`${BFF}/`);
      expect((await sessionOf(page)).username).toBe(b.email);
    } finally {
      client.close();
    }
  });

  // ---------------------------------------------------------------- negatives: no resume without a valid ticket

  test("SW-N1 cookie のないブラウザで B が A の X を開く: 失敗画面で、引換は呼ばれない", async ({ page, browser }) => {
    const b = await createB(browser, "swn1");
    const { client, challenge: x } = await startAsA(page, "swn1a");
    const context = await browser.newContext({ locale: "ja-JP" });
    try {
      const tab = await context.newPage();
      permitReset(b.email);
      await kratosLogin(tab, b.email);
      await resetLog();
      await tab.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(x)}`);
      await expectFailureScreen(tab);
      expect(entriesOf(await proxyLog(), "bff", "POST", REDEEM)).toHaveLength(0);
    } finally {
      await context.close();
      client.close();
    }
  });

  test("SW-N2 cookie の改変: 失敗画面と警告ログ。引換は呼ばれず、遷移しない", async ({ page, browser }) => {
    const b = await createB(browser, "swn2");
    const { client, challenge: x, context } = await startAsA(page, "swn2a");
    try {
      const authorize = watchAuthorize(page);
      await pressSwitch(page);
      const cookie = (await context.cookies()).find((item) => item.name === "ratcap_switch");
      expect(cookie).toBeTruthy();
      await context.addCookies([{ ...(cookie as NonNullable<typeof cookie>), value: `${(cookie as NonNullable<typeof cookie>).value.slice(0, -4)}AAAA` }]);
      await resetLog();
      permitReset(b.email);
      await loginWithForm(page, b.email);
      await waitForConsentOf(page, x);
      expect(challengeOf(page.url())).toBe(x);
      await expectFailureScreen(page);
      expect(entriesOf(await proxyLog(), "bff", "POST", REDEEM)).toHaveLength(0);
      expect(authorize.of(client.id)).toHaveLength(0);
      expect(switchTickets(client.id)).toEqual([{ used: false }]);
      await expect.poll(() => readFileSync(BFF_LOG, "utf8"), { timeout: 10_000 }).toContain("ignoring an invalid ratcap_switch cookie");
    } finally {
      client.close();
    }
  });
});

// ---------------------------------------------------------------- the old session never comes back (every scenario: its own context)

test.describe("旧セッションの復活の防止 (認証世代)", () => {
  /**
   * A's SPA authorization, driven by a request context that has A's cookies (as a second tab would) and stopped right before its callback request.
   * The browser cannot be stopped there (a redirect hop is not routed), so the hops are followed by hand. Returns the callback URL and the cookies
   * the request would have carried: A's pending authorization, A's generation and A's Kratos session.
   */
  async function catchCallback(context: BrowserContext): Promise<{ url: string; cookies: string; pending: string }> {
    const api = await playwrightRequest.newContext({ storageState: await context.storageState() });
    try {
      let next = `${BFF}/auth/oauth/start?return_to=/`;
      for (let hop = 0; hop < 12; hop++) {
        const target = new URL(next);
        if (target.origin === BFF && target.pathname === "/auth/callback") break;
        const response = await api.get(next, { maxRedirects: 0 });
        const location = response.headers()["location"];
        expect(location, `hop ${hop} (${target.origin}${target.pathname}) redirects (status ${response.status()})`).toBeTruthy();
        next = new URL(location as string, next).toString();
      }
      expect(new URL(next).pathname, "the callback request was caught").toBe("/auth/callback");
      const cookies = (await api.storageState()).cookies.filter((cookie) => cookie.name === "ratcap_oauth" || cookie.name === "ratcap_auth_gen" || cookie.name === "ory_kratos_session");
      expect(cookies.map((cookie) => cookie.name).sort()).toEqual(["ory_kratos_session", "ratcap_auth_gen", "ratcap_oauth"]);
      return {
        url: next,
        cookies: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
        pending: (cookies.find((cookie) => cookie.name === "ratcap_oauth") as { value: string }).value,
      };
    } finally {
      await api.dispose();
    }
  }

  for (const phase of ["a", "b"] as const) {
    test(`SW-R1 古い callback の要求 (${phase === "a" ? "B のログイン前" : "B の callback の後"}): invalid_state で、交換はなく、A は返らない`, async ({ page, browser }) => {
      const b = await createB(browser, `swr1${phase}`);
      const { client, context, challenge: x } = await startAsA(page, `swr1${phase}a`);
      try {
        const caught = await catchCallback(context);
        await pressSwitch(page);
        if (phase === "b") {
          permitReset(b.email);
          await loginWithForm(page, b.email);
          await expectConsentOf(page, b, { username: "no-such-profile-zz" } as User, x);
        }
        // The late request carries A's pending authorization (sealed with A's generation); the browser's generation is not A's any more.
        await context.addCookies([{ name: "ratcap_oauth", value: caught.pending, url: BFF, httpOnly: true, sameSite: "Lax" }]);
        // The answer of the BFF itself (the SPA's login screen would send a signed-in B on to /): invalid_state, and nothing is issued.
        const tab = await context.newPage();
        const exchangesBefore = hydraTokenExchanges("ratcap-bff");
        const late = await tab.request.get(caught.url, { maxRedirects: 0 });
        expect(late.status()).toBe(302);
        expect(late.headers()["location"]).toBe("/login?error=invalid_state");
        const exchangesAfter = hydraTokenExchanges("ratcap-bff");
        expect(exchangesAfter, "Hydra's token endpoint was not asked: no code consumed, no token issued").toEqual(exchangesBefore);
        record(`switch:SW-R1(${phase})`, { hydraTokenExchangesBefore: exchangesBefore, hydraTokenExchangesAfter: exchangesAfter, location: late.headers()["location"] });
        const issued = late.headersArray().filter((header) => header.name.toLowerCase() === "set-cookie" && /^ratcap_(session|auth_gen)=[^;]/.test(header.value));
        expect(issued, "no session and no generation is issued").toEqual([]);
        const session = await sessionOf(tab);
        if (phase === "a") expect(session.status).toBe(401);
        else expect(session.username, "B stays").toBe(b.email);
        expect(await graphqlCode(tab)).toBe(phase === "a" ? "UNAUTHENTICATED" : null);
      } finally {
        client.close();
      }
    });

    test(`SW-R2 作られた後の callback の応答 (${phase === "a" ? "B の callback の前" : "B のログインし直しの後"}): A の session を注入しても 401 で、GraphQL は UNAUTHENTICATED`, async ({ page, browser }) => {
      const b = await createB(browser, `swr2${phase}`);
      const { client, context, a, challenge: x } = await startAsA(page, `swr2${phase}a`);
      const api = await playwrightRequest.newContext();
      try {
        const caught = await catchCallback(context);
        // The response that was being made: sent from another request context with the cookies of that moment, before the press.
        const exchangesBefore = hydraTokenExchanges("ratcap-bff");
        const response = await api.get(caught.url, { headers: { cookie: caught.cookies }, maxRedirects: 0 });
        expect(response.status()).toBe(302);
        expect(response.headers()["location"]).toBe("/");
        expect(hydraTokenExchanges("ratcap-bff").consumedCodes, "control of SW-R1: a valid callback does exchange its code, and the count shows it").toBe(exchangesBefore.consumedCodes + 1);
        const sessionCookie = response.headersArray().filter((header) => header.name.toLowerCase() === "set-cookie").map((header) => header.value).find((value) => value.startsWith("ratcap_session="));
        expect(sessionCookie, "the late response carries A's session").toBeTruthy();
        const value = (sessionCookie as string).split(";")[0]?.slice("ratcap_session=".length) as string;

        await pressSwitch(page);
        if (phase === "b") {
          permitReset(b.email);
          await loginWithForm(page, b.email);
          await expectConsentOf(page, b, a, x);
        }
        await context.addCookies([{ name: "ratcap_session", value, url: BFF, httpOnly: true, sameSite: "Lax" }]);
        const session = await sessionOf(page);
        expect(session.status, "A does not come back").toBe(401);
        expect(await graphqlCode(page)).toBe("UNAUTHENTICATED");
      } finally {
        await api.dispose();
        client.close();
      }
    });
  }

  test("SW-R3 / SW-R4 押す前に保存した A の session は、押した後に注入しても 401。対照: 別の context で A の session と世代を両方注入すると A が返る", async ({ page, browser }) => {
    const { client, context, a } = await startAsA(page, "swr3");
    try {
      const saved = (await context.cookies()).filter((cookie) => cookie.name === "ratcap_session" || cookie.name === "ratcap_auth_gen");
      expect(saved.map((cookie) => cookie.name).sort()).toEqual(["ratcap_auth_gen", "ratcap_session"]);
      await pressSwitch(page);
      expect((await sessionOf(page)).status).toBe(401);
      await context.addCookies(saved.filter((cookie) => cookie.name === "ratcap_session").map((cookie) => ({ name: cookie.name, value: cookie.value, url: BFF, httpOnly: true, sameSite: "Lax" as const })));
      expect((await sessionOf(page)).status, "R3: the session alone is not enough").toBe(401);
      expect(await graphqlCode(page)).toBe("UNAUTHENTICATED");

      const control = await browser.newContext({ locale: "ja-JP" });
      try {
        await control.addCookies(saved.map((cookie) => ({ name: cookie.name, value: cookie.value, url: BFF, httpOnly: true, sameSite: "Lax" as const })));
        const tab = await control.newPage();
        const session = await sessionOf(tab);
        expect(session, "R4: the same cookies, both of them, are A").toEqual({ status: 200, username: a.email });
        expect(await graphqlCode(tab)).toBeNull();
      } finally {
        await control.close();
      }
    } finally {
      client.close();
    }
  });
});
