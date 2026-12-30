import type { Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";

// AE-R (mock mode BFF, started by run.sh on its own port): a submit that cannot be answered keeps the screen and the input,
// and a resent code gets in.

const MOCK = "http://localhost:3900";
const RETRY = "もう一度お試しください";
const EMAIL = "ae-r@u3-e2e.example";

const scenario = async (page: Page, value: Record<string, unknown>): Promise<void> => {
  expect((await page.request.post(`${MOCK}/__mock/auth/scenario`, { data: value })).status()).toBe(204);
};

async function sendAndSubmit(page: Page): Promise<void> {
  await page.goto(`${MOCK}/login`);
  await page.locator("#login-email").fill(EMAIL);
  await page.getByRole("button", { name: "コードを送る", exact: true }).click();
  await page.locator("#login-code").fill("123456");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
}

async function resendAndLogIn(page: Page): Promise<void> {
  const resend = page.getByRole("button", { name: /^再送/ });
  await expect(resend).toBeEnabled({ timeout: 70_000 });
  await resend.click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.locator("#login-code").fill("123456");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await page.waitForURL(`${MOCK}/`);
  expect((await page.request.get(`${MOCK}/auth/session`)).status()).toBe(200);
}

test.describe("提出に答えがないときの表示 (mock)", () => {
  test.beforeEach(({ audit }) => audit.allowOrigin(MOCK));

  test("AE-R (a) 提出が retry: 帯が出て入力は残る。再送して入れる", async ({ page }) => {
    await scenario(page, { submit: "retry" });
    await sendAndSubmit(page);
    await expect(page.getByRole("alert")).toContainText(RETRY);
    await expect(page.locator("#login-code")).toHaveValue("123456");
    await scenario(page, {});
    await resendAndLogIn(page);
  });

  test("AE-R (b) 提出の要求が失敗 (abort): 帯が出て入力は残る。再送して入れる", async ({ page }) => {
    await scenario(page, {});
    await page.route(`${MOCK}/auth/login/code/verify`, (route) => route.abort());
    await sendAndSubmit(page);
    await expect(page.getByRole("alert")).toContainText(RETRY);
    await expect(page.locator("#login-code")).toHaveValue("123456");
    await page.unroute(`${MOCK}/auth/login/code/verify`);
    await resendAndLogIn(page);
  });
});
