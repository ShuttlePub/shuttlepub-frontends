import type { Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import { BFF, createIdentity, proxyLog, rand, resetLog } from "../support/stack.ts";
import { addAuthenticator, addPasskeyOnScreen, identityIds, kratosPasskeys } from "../support/passkey.ts";
import { kratosLogin, spaLogin } from "../support/world.ts";

// AU-4 (plan 2.11, 6.3): a passkey without user verification is refused by the BFF and never reaches Kratos. run.sh runs
// this file alone, with the BFF's KRATOS_PUBLIC_URL on the counting listener of the fault proxy.

const ORIGIN = { Origin: BFF };
const USER_VERIFIED = 0x04;

/** The submissions that reached Kratos' public API since the last resetLog. */
const submissions = async (path: "/self-service/login" | "/self-service/settings"): Promise<number> =>
  (await proxyLog()).filter((entry) => entry.listener === "kratos" && entry.method === "POST" && entry.path === path).length;

const logout = async (page: Page): Promise<void> => {
  expect((await page.request.post(`${BFF}/auth/logout`, { headers: ORIGIN })).status()).toBe(200);
};

async function passkeyLogin(page: Page): Promise<void> {
  await page.goto(`${BFF}/login`);
  await resetLog();
  await page.getByRole("button", { name: "passkey でログイン", exact: true }).click();
}

/** Clears the UV flag of the assertion on its way to the BFF (the flags byte follows the 32 byte RP id hash). */
async function clearUserVerified(page: Page): Promise<void> {
  await page.route(`${BFF}/auth/login/passkey`, async (route) => {
    const body = route.request().postDataJSON() as { credential: string };
    const credential = JSON.parse(body.credential) as { response: { authenticatorData: string } };
    const data = Buffer.from(credential.response.authenticatorData, "base64url");
    data[32] = data[32]! & ~USER_VERIFIED;
    credential.response.authenticatorData = data.toString("base64url");
    await route.continue({ postData: JSON.stringify({ ...body, credential: JSON.stringify(credential) }) });
  });
}

test("AU-4 UV のある passkey だけが Kratos に届く。UV のないログインと登録は 400 uv_required", async ({ page }) => {
  const email = `au4-${rand()}@u3-e2e.example`;
  await createIdentity(email);
  await kratosLogin(page, email);
  await spaLogin(page);
  const identityId = (await identityIds(email))[0] as string;

  // Positive controls: one submission each, and both succeed.
  const verifying = await addAuthenticator(page);
  await page.goto(`${BFF}/signup/passkey`);
  await resetLog();
  await addPasskeyOnScreen(page, "AU-4");
  expect(await submissions("/self-service/settings")).toBe(1);
  expect(await kratosPasskeys(identityId)).toHaveLength(1);

  await logout(page);
  await passkeyLogin(page);
  await page.waitForURL(`${BFF}/`);
  expect(await submissions("/self-service/login")).toBe(1);

  // A login whose UV bit is cleared.
  await logout(page);
  await clearUserVerified(page);
  const answered = page.waitForResponse(`${BFF}/auth/login/passkey`);
  await passkeyLogin(page);
  const login = await answered;
  expect({ status: login.status(), body: await login.json() }).toEqual({ status: 400, body: { error: "uv_required" } });
  expect(await submissions("/self-service/login")).toBe(0);
  expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(401);
  await page.unroute(`${BFF}/auth/login/passkey`);

  // A registration by an authenticator that cannot verify the user.
  await passkeyLogin(page);
  await page.waitForURL(`${BFF}/`);
  await verifying.remove();
  await addAuthenticator(page, { uv: false });
  await page.goto(`${BFF}/signup/passkey`);
  await resetLog();
  await page.locator("#passkey-name").fill("AU-4 の UV なし");
  const [added] = await Promise.all([page.waitForResponse(`${BFF}/auth/passkey`), page.getByRole("button", { name: "登録を始める", exact: true }).click()]);
  expect({ status: added.status(), body: await added.json() }).toEqual({ status: 400, body: { error: "uv_required" } });
  await expect(page.getByRole("alert")).toContainText("もう一度お試しください");
  expect(await submissions("/self-service/settings")).toBe(0);
  expect(await kratosPasskeys(identityId)).toHaveLength(1);
});
