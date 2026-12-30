import { expect, test } from "../support/audit.ts";
import {
  BFF,
  HYDRA_ACCEPT,
  LINK_POST,
  addRule,
  attemptStates,
  auditCount,
  clearRules,
  consentRequestStatus,
  entriesOf,
  linkCount,
  newLinkClient,
  proxyLog,
  record,
  resetLog,
  sleep,
} from "../support/stack.ts";
import { formatText, placeText } from "../../../../packages/auth-core/src/link-consent-text.ts";
import { T, chooseAndAllow, expectOutageBanner, linkOf, listLinks, newUser, openConsent, ownerToken } from "../support/world.ts";

/** `{place}` を含む文言は整形してから期待値にする (名前が分からない画面は予備の言い方)。 */
const withPlace = (template: string, name: string | null): string => formatText(template, { place: placeText("ja", name) });

// RE-03 (C, effective TTL): run by run.sh against a Hydra whose consent request TTL is short (E2E_CONSENT_TTL).
test.describe("期限切れ (C) と実効 TTL", () => {
  test.afterEach(async () => {
    await clearRules();
  });

  test("challenge の期限が切れた後の同意の送信は『期限切れ』になり、接続元に戻る導線がある。TTL を実測する", async ({ page }) => {
    const user = await newUser(page, "ttl");
    const client = await newLinkClient();
    try {
      const challenge = await openConsent(page, client);
      const startedAt = Date.now();
      const first = await consentRequestStatus(challenge);
      const second = await consentRequestStatus(challenge);
      expect([first, second], "an unprocessed challenge can be read again").toEqual([200, 200]);

      // Fill in the selection while the challenge is still valid, so that the POST is what meets the expiry.
      await page.locator('[data-step="s1"] [data-go="s2"]').click();
      await page.locator("label.pf", { hasText: user.username }).locator('input[type="radio"]').check();
      await page.locator("#lc-next").click();

      let lastOk = startedAt;
      let status = 200;
      for (let waited = 0; waited < 120_000 && status === 200; waited += 1_000) {
        await sleep(1_000);
        status = await consentRequestStatus(challenge);
        if (status === 200) lastOk = Date.now();
      }
      expect(status, "Hydra stops serving the challenge once it has expired").toBe(401);
      const expiredAfterMs = Date.now() - startedAt;
      record("hydraConsentTtl", {
        configuredTtl: process.env.E2E_CONSENT_TTL ?? "5m",
        lastGet200AfterMs: lastOk - startedAt,
        firstGet401AfterMs: expiredAfterMs,
        statusAfterExpiry: status,
        hydra: "v2.3.0 admin GET /admin/oauth2/auth/requests/consent",
      });

      await page.locator('section[data-step^="s3-"]:not([hidden]) button[name="decision"][value="allow"]').click();
      await expect(page.locator("h1.title")).toHaveText(T.expiredTitle);
      const back = page.getByRole("link", { name: withPlace(T.backToClient, client.name) });
      await expect(back).toBeVisible();
      expect(await back.getAttribute("href")).toBe(client.origin);
      await expect(page.getByRole("link", { name: T.home })).toBeVisible();
      record("expiredScreen", { title: T.expiredTitle, backToClientHref: client.origin, homeLink: true });
    } finally {
      client.close();
    }
  });

  test("確定の後に受付期限が切れると、再試行は 410 consent_restart_required: やり直しの案内と接続元に戻る導線が出て、確定済みの link・監査は残る (再試行の帯にしない)", async ({ page }) => {
    const user = await newUser(page, "restart");
    const tab = await page.context().newPage();
    const token = await ownerToken(tab);
    await tab.close();
    const client = await newLinkClient();
    try {
      const challenge = await openConsent(page, client);
      // The business change is committed, only the accept does not reach Hydra (so no verifier was handed over).
      await addRule({ listener: "hydra", method: "PUT", path: HYDRA_ACCEPT, action: "reset", times: 1 });
      await chooseAndAllow(page, user.username);
      await expectOutageBanner(page);
      expect(attemptStates(client.id)).toEqual(["committed"]);
      expect(linkCount(client.id)).toBe(1);
      expect(auditCount(client.id)).toBe(1);

      // The window in which Hydra accepts the consent request passes (the short TTL of this phase).
      let status = 200;
      for (let waited = 0; waited < 120_000 && status === 200; waited += 1_000) {
        await sleep(1_000);
        status = await consentRequestStatus(challenge);
      }
      expect(status, "Hydra no longer serves the challenge").toBe(401);

      await resetLog();
      await expect(async () => {
        await page.getByRole("button", { name: T.retry }).click();
        await expect(page.locator("h1.title")).toHaveText(withPlace(T.restartTitle, client.name), { timeout: 5_000 });
      }).toPass({ timeout: 60_000, intervals: [1_000, 3_000, 5_000] });

      // 410 consent_restart_required (Hydra's 401 request_unauthorized for the accept), not the retry band and not "expired".
      const answers = entriesOf(await proxyLog(), "bff", "POST", LINK_POST);
      expect(answers.length).toBeGreaterThanOrEqual(1);
      expect(answers[answers.length - 1]).toMatchObject({ status: 410, code: "consent_restart_required" });
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(page.locator("body")).toContainText(T.restartBody);
      const back = page.getByRole("link", { name: withPlace(T.backToClient, client.name) });
      await expect(back).toBeVisible();
      expect(await back.getAttribute("href")).toBe(client.origin);
      await expect(page.getByRole("link", { name: T.home })).toBeVisible();

      // The committed consent stays: the link, the audit and the attempt are not undone.
      expect(attemptStates(client.id)).toEqual(["committed"]);
      expect(linkCount(client.id)).toBe(1);
      expect(auditCount(client.id)).toBe(1);
      expect(linkOf(await listLinks(token, user.profileNanoid), client)?.status).toBe("active");
      record("restartRequiredScreen", { status: 410, code: "consent_restart_required", title: withPlace(T.restartTitle, client.name), backToClientHref: client.origin, homeLink: true, linkAndAuditKept: true });
    } finally {
      client.close();
    }
  });

  test("未知の challenge の GET は期限切れの画面で、接続元に戻る導線は出ない (ホームだけ)", async ({ page }) => {
    await newUser(page, "unknown");
    const unknown = "x".repeat(40);
    await page.goto(`${BFF}/oauth2/consent?consent_challenge=${unknown}`);
    await expect(page.locator("h1.title")).toBeVisible();
    await expect(page.getByRole("link", { name: withPlace(T.backToClient, null) })).toHaveCount(0);
    await expect(page.getByRole("link", { name: T.home })).toBeVisible();
    await expect(page.getByRole("link", { name: T.home })).toHaveText(T.homeShort);
    expect(await consentRequestStatus(unknown)).toBeGreaterThanOrEqual(400);
  });
});
