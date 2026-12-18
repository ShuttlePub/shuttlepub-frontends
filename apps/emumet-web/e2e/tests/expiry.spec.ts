import { expect, test } from "@playwright/test";
import { BFF, consentRequestStatus, newLinkClient, record, sleep } from "../support/stack.ts";
import { T, newUser, openConsent } from "../support/world.ts";

// RE-03 (C, effective TTL): run by run.sh against a Hydra whose consent request TTL is short (E2E_CONSENT_TTL).
test.describe("期限切れ (C) と実効 TTL", () => {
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
      const back = page.getByRole("link", { name: T.backToClient });
      await expect(back).toBeVisible();
      expect(await back.getAttribute("href")).toBe(client.origin);
      await expect(page.getByRole("link", { name: T.home })).toBeVisible();
      record("expiredScreen", { title: T.expiredTitle, backToClientHref: client.origin, homeLink: true });
    } finally {
      client.close();
    }
  });

  test("未知の challenge の GET は期限切れの画面で、接続元に戻る導線は出ない (ホームだけ)", async ({ page }) => {
    await newUser(page, "unknown");
    const unknown = "x".repeat(40);
    await page.goto(`${BFF}/oauth2/consent?consent_challenge=${unknown}`);
    await expect(page.locator("h1.title")).toBeVisible();
    await expect(page.getByRole("link", { name: T.backToClient })).toHaveCount(0);
    await expect(page.getByRole("link", { name: T.home })).toBeVisible();
    expect(await consentRequestStatus(unknown)).toBeGreaterThanOrEqual(400);
  });
});
