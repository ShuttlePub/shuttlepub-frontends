import type { Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import { BFF, createIdentity, rand } from "../support/stack.ts";
import { mailbox } from "../support/mail.ts";
import { permitReset } from "../support/permit-reset.ts";
import { setUpRecoveryCodes } from "../support/lookup-identity.ts";
import { kratosLogin, loginWithForm } from "../support/world.ts";

// Recovery codes as the only second step (plan 6.2: A2a-2FA, AU-9): C-54 from the start, and the resume after the
// authorization asked for the second step.

const ORIGIN = { Origin: BFF };

/** An identity with recovery codes, signed out again. */
async function recoveryOnly(page: Page, label: string): Promise<{ email: string; codes: string[] }> {
  const email = `${label}-${rand()}@u3-e2e.example`;
  await createIdentity(email);
  await kratosLogin(page, email);
  const codes = await setUpRecoveryCodes(page.context());
  expect((await page.request.post(`${BFF}/auth/logout`, { headers: ORIGIN })).status()).toBe(200);
  return { email, codes };
}

async function submitRecoveryCode(page: Page, code: string): Promise<void> {
  await page.locator("#login-recovery").fill(code);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
}

async function expectRecoveryScreen(page: Page, left: number): Promise<void> {
  await expect(page.getByRole("heading", { name: "2 段階認証" })).toBeVisible();
  await expect(page.locator("#login-recovery")).toBeVisible();
  await expect(page.locator("form")).toContainText(`使ったコードは無効になります · 残り ${left}`);
  await expect(page.getByRole("button", { name: "認証アプリのコードを使う" })).toHaveCount(0);
}

test.describe("リカバリーコードだけの 2 段階認証", () => {
  test("A2a-2FA C-54: 誤りは誤りの表示。正しいコードで入り、残りが 1 減る", async ({ page }) => {
    const { email, codes } = await recoveryOnly(page, "rec");
    permitReset(email);
    await page.goto(`${BFF}/login`);
    await loginWithForm(page, email);
    await expectRecoveryScreen(page, codes.length);
    await submitRecoveryCode(page, "00000000");
    await expect(page.locator("form")).toContainText("コードが正しくないか、期限が切れています");
    await submitRecoveryCode(page, codes[0] as string);
    await page.waitForURL(`${BFF}/`);
    expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(200);
    const assurance = (await (await page.request.get(`${BFF}/auth/login/next`)).json()) as { next: string; recovery_codes_left: number };
    expect(assurance).toMatchObject({ next: "authorize", recovery_codes_left: codes.length - 1 });
  });

  test("AU-9 コードだけで認可を始めると second_step_required → C-54 → resume → 元の戻り先 (/accounts/new)", async ({ page }) => {
    const { email, codes } = await recoveryOnly(page, "au9");
    permitReset(email);
    // The first step only: the screen is not used, so the second step is not asked for yet.
    const box = await mailbox(email);
    expect((await page.request.post(`${BFF}/auth/login/code`, { headers: ORIGIN, data: { email } })).status()).toBe(200);
    const verified = await page.request.post(`${BFF}/auth/login/code/verify`, { headers: ORIGIN, data: { email, code: await box.next("login") } });
    expect(((await verified.json()) as { next: string }).next).toBe("second_step");

    await page.goto(`${BFF}/auth/oauth/start?return_to=/accounts/new`);
    await page.waitForURL(/\/login\?error=second_step_required/);
    expect(new URL(page.url()).searchParams.get("return_to")).toBeNull();
    await expectRecoveryScreen(page, codes.length);
    await submitRecoveryCode(page, codes[0] as string);
    await page.waitForURL(`${BFF}/accounts/new`);
    expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(200);
  });
});
