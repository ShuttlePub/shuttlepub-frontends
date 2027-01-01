import type { Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import { BFF, createIdentity, rand, record } from "../support/stack.ts";
import { mailCount } from "../support/mail.ts";

// AE-6 (real time, its own phase of run.sh): the limits of Emumet as the screen shows them. No permit reset and no seeding.

const resendButton = (page: Page) => page.getByRole("button", { name: /^再送/ });

async function sendFromScreen(page: Page, email: string): Promise<void> {
  await page.goto(`${BFF}/login`);
  await page.locator("#login-email").fill(email);
  await page.getByRole("button", { name: "コードを送る", exact: true }).click();
  await expect(page.locator("#login-code")).toBeVisible();
}

test.describe("送信の間隔と 1 時間の上限 (AE-6)", () => {
  test("interval は「再送 m:ss」。別の端末が先に 60 秒を使った場合。15 回の後は「再送 制限中」と時刻", async ({ page, browser }) => {
    test.setTimeout(20 * 60_000);
    const startedAt = Date.now();
    const email = `hourly-${rand()}@u3-e2e.example`;
    await createIdentity(email);

    await sendFromScreen(page, email);
    await expect(resendButton(page)).toHaveText(/^再送 (1:00|0:5\d)$/);
    await expect(resendButton(page)).toBeDisabled();
    await expect.poll(() => mailCount(email)).toBe(1);

    const other = await browser.newContext({ locale: "ja-JP" });
    try {
      const tab = await other.newPage();
      await sendFromScreen(tab, email);
      await expect(resendButton(tab)).toHaveText(/^再送 0:[0-5]\d$/);
      await expect(resendButton(tab)).toBeDisabled();
    } finally {
      await other.close();
    }
    expect(await mailCount(email)).toBe(1);

    for (let permit = 2; permit <= 15; permit += 1) {
      await expect(resendButton(page)).toBeEnabled({ timeout: 70_000 });
      await resendButton(page).click();
      await expect.poll(() => mailCount(email), { timeout: 30_000 }).toBe(permit);
      await expect(resendButton(page)).toHaveText(/^再送 (1:00|0:5\d)$/);
    }

    await expect(resendButton(page)).toBeEnabled({ timeout: 70_000 });
    await resendButton(page).click();
    await expect(resendButton(page)).toHaveText("再送 制限中");
    await expect(resendButton(page)).toBeDisabled();
    await expect(page.locator("form")).toContainText(/送信の上限に達しました · \d{2}:\d{2} 以降にもう一度お試しください/);
    expect(await mailCount(email)).toBe(15);
    record("auth:AE-6", { permits: 15, mails: 15, limited: true, seconds: Math.round((Date.now() - startedAt) / 1000) });
  });
});
