import { type Browser } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import {
  BFF,
  EMUMET_BROWSER,
  HYDRA_ACCEPT,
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
} from "../support/stack.ts";
import {
  T,
  challengeOf,
  chooseAndAllow,
  expectOutageBanner,
  finish,
  kratosLogin,
  kratosSessionValue,
  loginWithForm,
  newUser,
  openConsent,
} from "../support/world.ts";
import { permitReset } from "../support/permit-reset.ts";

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
      permitReset(email);
      await loginWithForm(page, email);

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

// RE-04: pressing the account icon of the consent screen now logs out at once and continues the consent with another account
// (switch-account.spec.ts: SW-1 … SW-R4). What stays here is what another subject's session does and does not receive.
test.describe("別の subject のセッションの扱い", () => {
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
        permitReset(intruder.email);
        await kratosLogin(page2, intruder.email);
        const screen = await page2.request.get(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`);
        const html = await screen.text();
        expect(html).toContain(T.failTitle);
        expect(html).not.toContain("resume_token");
        expect(html).not.toContain(owner.username);

        // Emumet as the browser reaches it, so that the intruder's Kratos cookie is sent (and really is there).
        expect(await kratosSessionValue(context)).toBeTruthy();
        const direct = await page2.request.get(`${EMUMET_BROWSER}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`);
        expect(direct.status()).toBe(403);
        expect(await direct.text()).not.toContain(resumeToken as string);

        const resumed = await page2.request.post(`${EMUMET_BROWSER}/oauth2/consent/link`, { data: { consent_challenge: challenge, resume_token: resumeToken } });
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
