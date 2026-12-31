import type { Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";

// AE-R (mock mode BFF, started by run.sh on its own port): a submit that cannot be answered keeps the screen and the input,
// and a resent code gets in. The mock takes one fixed code, so the input of before the resend is another one: it is still
// refused after the resend, and the login is the one of the code typed afterwards.

const MOCK = "http://localhost:3900";
const RETRY = "もう一度お試しください";
const WRONG = "コードが正しくないか、期限が切れています";
const EMAIL = "ae-r@u3-e2e.example";
const OLD_INPUT = "111111";
const NEW_CODE = "123456";

const scenario = async (page: Page, value: Record<string, unknown>): Promise<void> => {
  expect((await page.request.post(`${MOCK}/__mock/auth/scenario`, { data: value })).status()).toBe(204);
};

async function sendAndSubmit(page: Page): Promise<void> {
  await page.goto(`${MOCK}/login`);
  await page.locator("#login-email").fill(EMAIL);
  await page.getByRole("button", { name: "コードを送る", exact: true }).click();
  await page.locator("#login-code").fill(OLD_INPUT);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
}

async function submit(page: Page, code: string, status: number): Promise<void> {
  const [response] = await Promise.all([
    page.waitForResponse(`${MOCK}/auth/login/code/verify`),
    page.getByRole("button", { name: "ログイン", exact: true }).click(),
  ]);
  expect(response.request().postDataJSON()).toEqual({ email: EMAIL, code });
  expect(response.status()).toBe(status);
}

async function resendAndLogIn(page: Page): Promise<void> {
  const resend = page.getByRole("button", { name: /^再送/ });
  await expect(resend).toBeEnabled({ timeout: 70_000 });
  const [response] = await Promise.all([page.waitForResponse(`${MOCK}/auth/login/code/resend`), resend.click()]);
  expect(response.request().postDataJSON()).toEqual({ email: EMAIL });
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ state: "sent" });
  // The answer reached the screen: no banner, and the wait until the next resend runs again.
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(resend).toBeDisabled();

  await submit(page, OLD_INPUT, 400);
  await expect(page.getByRole("alert")).toContainText(WRONG);
  expect((await page.request.get(`${MOCK}/auth/session`)).status()).toBe(401);

  await page.locator("#login-code").fill(NEW_CODE);
  await submit(page, NEW_CODE, 200);
  await page.waitForURL(`${MOCK}/`);
  expect((await page.request.get(`${MOCK}/auth/session`)).status()).toBe(200);
}

test.describe("提出に答えがないときの表示 (mock)", () => {
  test.beforeEach(({ audit }) => audit.allowOrigin(MOCK));

  test("AE-R (a) 提出が retry: 帯が出て入力は残る。再送して入れる", async ({ page }) => {
    await scenario(page, { submit: "retry" });
    await sendAndSubmit(page);
    await expect(page.getByRole("alert")).toContainText(RETRY);
    await expect(page.locator("#login-code")).toHaveValue(OLD_INPUT);
    await scenario(page, {});
    await resendAndLogIn(page);
  });

  test("AE-R (b) 提出の要求が失敗 (abort): 帯が出て入力は残る。再送して入れる", async ({ page }) => {
    await scenario(page, {});
    await page.route(`${MOCK}/auth/login/code/verify`, (route) => route.abort());
    await sendAndSubmit(page);
    await expect(page.getByRole("alert")).toContainText(RETRY);
    await expect(page.locator("#login-code")).toHaveValue(OLD_INPUT);
    await page.unroute(`${MOCK}/auth/login/code/verify`);
    await resendAndLogIn(page);
  });
});
