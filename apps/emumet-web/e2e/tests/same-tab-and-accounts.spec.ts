import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  BFF,
  EMUMET,
  HYDRA_ACCEPT,
  PASSWORD,
  addRule,
  attemptStates,
  clearRules,
  consentRequestStatus,
  createIdentity,
  entriesOf,
  linkCount,
  newLinkClient,
  proxyLog,
  rand,
  record,
  resetLog,
  sleep,
} from "../support/stack.ts";
import {
  T,
  challengeOf,
  chooseAndAllow,
  expectOutageBanner,
  finish,
  kratosLogin,
  newUser,
  openConsent,
} from "../support/world.ts";

async function readScreen(page: Page): Promise<string> {
  const read = await page.evaluate(() => ({
    form: document.querySelector("#lc-form") !== null,
    title: document.querySelector("h1.title")?.textContent?.trim() ?? null,
    path: location.pathname,
  }));
  if (read.form) return "consent";
  if (read.title === T.failTitle) return "failed";
  return read.title === null ? `other:${read.path}` : `other:${read.title}`;
}

/** The screen once navigations (the link, the SPA's own redirect) have settled: the same reading twice in a row. */
async function screenOf(page: Page): Promise<string> {
  let previous = "";
  for (let attempt = 0; attempt < 30; attempt++) {
    await page.waitForLoadState("load");
    const current = await readScreen(page).catch(() => "navigating");
    if (current === previous && current !== "navigating") return current;
    previous = current;
    await sleep(700);
  }
  return previous;
}

async function userInOwnContext(browser: Browser, label: string): Promise<{ email: string; username: string; close: () => Promise<void> }> {
  const context = await browser.newContext({ locale: "ja-JP" });
  const page = await context.newPage();
  const user = await newUser(page, label);
  return { email: user.email, username: user.username, close: () => context.close() };
}

test.describe("Profile を作って同じタブで同意に戻る (V0-B)", () => {
  test("同意 → Profile を作成 (未ログインならログインを挟む) → 同じタブで同じ challenge に戻る → 一覧に出る → 同意が成り立つ", async ({ page }) => {
    // A Kratos session only: no emumet-web session and no Profile yet.
    const email = `creator-${rand()}@u3-e2e.example`;
    await createIdentity(email);
    await kratosLogin(page, email);
    const client = await newLinkClient();
    try {
      const challenge = await openConsent(page, client);
      await page.locator('[data-step="s1"] [data-go="s2"]').click();
      await expect(page.locator('input[name="profile_id"]')).toHaveCount(0);
      await page.getByRole("link", { name: T.createProfile }).click();

      // /accounts/new needs the emumet-web session: the login screen carries the consent URL and "then=create".
      await page.waitForURL(/\/login\?/);
      const login = new URL(page.url());
      expect(login.searchParams.get("then")).toBe("create");
      expect(login.searchParams.get("return_to")).toBe(`/oauth2/consent?consent_challenge=${challenge}`);
      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[type="password"]').fill(PASSWORD);
      await page.getByRole("button", { name: "Login", exact: true }).click();

      await page.waitForURL(/\/accounts\/new\?return_to=/);
      const username = `u3new${rand()}`.toLowerCase();
      await page.locator("#new-account-name").fill(`U3 ${username}`);
      await page.locator("#new-username").fill(username);
      await page.getByRole("button", { name: "作成", exact: true }).click();
      await page.getByRole("button", { name: "作成", exact: true }).click();

      // Same tab, same challenge: Emumet still serves it and the new Profile is in the list.
      await page.waitForURL((url) => url.pathname === "/oauth2/consent");
      expect(challengeOf(page.url())).toBe(challenge);
      expect(await consentRequestStatus(challenge), "Hydra still serves the challenge after the detour").toBe(200);
      await expect(page.locator("#lc-form")).toBeVisible();
      await expect(page.locator("label.pf", { hasText: username })).toHaveCount(1);

      await chooseAndAllow(page, username);
      const tokens = await finish(page, client);
      expect(tokens.refresh).toBeTruthy();
      expect(linkCount(client.id)).toBe(1);
      record("sameTab", {
        reGetOfTheSameChallengeAfterDetour: true,
        newProfileInList: true,
        acceptAndCodeExchangeAfterDetour: true,
        detour: "consent → /accounts/new → login (SPA) → create → same consent URL",
      });
    } finally {
      client.close();
    }
  });
});

// RE-04 (B3): what the icon does today is measured and pinned here. The approved behavior (switch to another account through the
// icon and continue the consent) is NOT reached: it needs the authorization request to be restarted with a new challenge, and the
// request_url that would allow it is neither in the link-consent-api contract nor in Emumet 7467e9a. A follow-up unit owns it.
test.describe("別のアカウントでログインするアイコンの往復 (V0-B B3。現状の実測。別アカウントでの再開導線は未達)", () => {
  test("SPA のセッションがあるとき: アイコンは同じ challenge の同意に戻る (アカウントは切り替わらない)", async ({ page }) => {
    const user = await newUser(page, "spa");
    const client = await newLinkClient();
    try {
      const challenge = await openConsent(page, client);
      const before = (await page.locator(".nav-user .nm").textContent())?.trim();
      await page.getByRole("link", { name: T.switchAccount }).click();
      await page.waitForURL((url) => url.pathname === "/oauth2/consent" || url.pathname === "/login");
      await page.waitForLoadState("load");
      const screen = await screenOf(page);
      const after = (await page.locator(".nav-user .nm").textContent().catch(() => null))?.trim() ?? null;
      record("switchIcon:withSpaSession", { screen, path: new URL(page.url()).pathname, sameChallenge: new URL(page.url()).searchParams.get("consent_challenge") === challenge, accountBefore: before, accountAfter: after, user: user.email });
      expect(screen, "the SPA session sends the login screen straight back to the consent URL").toBe("consent");
      expect(new URL(page.url()).searchParams.get("consent_challenge")).toBe(challenge);
      expect(after, "the account does not change by this path").toBe(before);
    } finally {
      client.close();
    }
  });

  test("SPA のセッションがないとき: ログインで別アカウントへ → 元の challenge は 403 (失敗画面)。接続元から始め直すと別の subject の新しい challenge が出る", async ({ page, browser }) => {
    const other = await userInOwnContext(browser, "other");
    // A: a Kratos session and no emumet-web session.
    const emailA = `first-${rand()}@u3-e2e.example`;
    await createIdentity(emailA);
    await kratosLogin(page, emailA);
    const client = await newLinkClient();
    try {
      const oldChallenge = await openConsent(page, client);
      await page.getByRole("link", { name: T.switchAccount }).click();
      await page.waitForURL(/\/login\?/);
      expect(new URL(page.url()).searchParams.get("return_to")).toBe(`/oauth2/consent?consent_challenge=${oldChallenge}`);
      await page.locator('input[type="email"]').fill(other.email);
      await page.locator('input[type="password"]').fill(PASSWORD);
      await page.getByRole("button", { name: "Login", exact: true }).click();

      await page.waitForURL((url) => url.pathname === "/oauth2/consent" || url.pathname === "/");
      const screen = await screenOf(page);
      const body = await page.locator("body").innerText();
      record("switchIcon:withoutSpaSession", { screen, path: new URL(page.url()).pathname, sameChallenge: new URL(page.url()).searchParams.get("consent_challenge") === oldChallenge });
      // Never the other account's list under the first account's challenge.
      expect(body).not.toContain(other.username);
      expect(screen, "the challenge belongs to the first subject: Emumet answers 403 and the BFF shows the failure screen").toBe("failed");
      expect(new URL(page.url()).searchParams.get("consent_challenge")).toBe(oldChallenge);

      // Starting again from the service (prompt=login) gives a new challenge of the signed-in subject.
      const next = await openConsent(page, client, { prompt: "login" });
      expect(next).not.toBe(oldChallenge);
      await page.locator('[data-step="s1"] [data-go="s2"]').click();
      await expect(page.locator("label.pf", { hasText: other.username })).toBeVisible();
      record("switchIcon:restartFromService", { newChallenge: true, listsOnlyTheSignedInSubject: true });
    } finally {
      client.close();
      await other.close();
    }
  });

  test("別の subject のセッションには、確定済みの内容も resume_token も渡らない (403)", async ({ page, browser }) => {
    const owner = await newUser(page, "owner");
    const intruder = await userInOwnContext(browser, "intruder");
    const client = await newLinkClient();
    try {
      const challenge = await openConsent(page, client);
      await addRule({ listener: "hydra", method: "PUT", path: HYDRA_ACCEPT, action: "reset", times: 1 });
      await chooseAndAllow(page, owner.username);
      await expectOutageBanner(page);
      expect(attemptStates(client.id)).toEqual(["committed"]);

      // The owner's committed screen carries a resume token.
      const resume = await page.context().newPage();
      await resume.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`);
      const resumeToken = await resume.locator('input[name="resume_token"]').getAttribute("value");
      expect(resumeToken).toBeTruthy();

      // Another subject: the BFF screen is the failure screen, Emumet answers 403 without anything of the owner.
      const context = await browser.newContext({ locale: "ja-JP" });
      try {
        const page2 = await context.newPage();
        await kratosLogin(page2, intruder.email);
        const screen = await page2.request.get(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`);
        const html = await screen.text();
        expect(html).toContain(T.failTitle);
        expect(html).not.toContain("resume_token");
        expect(html).not.toContain(owner.username);

        const direct = await page2.request.get(`${EMUMET}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`);
        expect(direct.status()).toBe(403);
        expect(await direct.text()).not.toContain(resumeToken as string);

        const resumed = await page2.request.post(`${EMUMET}/oauth2/consent/link`, { data: { consent_challenge: challenge, resume_token: resumeToken } });
        expect(resumed.status()).toBe(403);
        expect(await resumed.text()).not.toContain("redirect_to");
      } finally {
        await context.close();
      }
      // The committed consent is untouched and the owner can still finish it.
      expect(attemptStates(client.id)).toEqual(["committed"]);
      await resetLog();
      await resume.getByRole("button", { name: T.retry }).click();
      await expect(resume.locator("h1.title")).toHaveText(T.okTitle);
      expect(entriesOf(await proxyLog(), "hydra", "PUT", HYDRA_ACCEPT).length).toBe(1);
    } finally {
      await clearRules();
      client.close();
      await intruder.close();
    }
  });
});
