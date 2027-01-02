import { expect, test } from "../support/audit.ts";
import { BFF, EMUMET, createIdentity, rand } from "../support/stack.ts";
import { mailbox } from "../support/mail.ts";
import { setUpRecoveryCodes } from "../support/lookup-identity.ts";
import { addAuthenticator, addPasskeyOnScreen, identityIds, kratosPasskeys, passkeyNames } from "../support/passkey.ts";
import { openRegistration } from "../support/registration.ts";
import { kratosLogin, kratosSessionValue, ownerToken, spaLogin } from "../support/world.ts";

// passkey through the real BFF, Emumet and Kratos with Chromium's virtual authenticator (plan 6.3: AU-6, AU-3).

const ORIGIN = { Origin: BFF };

test.describe("passkey", () => {
  test.beforeAll(({ browser }) => openRegistration(browser));

  test("AU-6 C-60 passkey で作る → C-61 → C-62 (端末の名前) → C-64。名前付きの passkey が 1 つ", async ({ page }) => {
    const email = `au6-${rand()}@u3-e2e.example`;
    const name = "AU-6 の端末";
    await addAuthenticator(page);
    await page.goto(`${BFF}/signup`);
    await page.locator("#signup-email").fill(email);
    const box = await mailbox(email);
    await page.getByRole("button", { name: "passkey で作る", exact: true }).click();
    await page.locator("#signup-code").fill(await box.next("registration"));
    await page.getByRole("button", { name: "次へ", exact: true }).click();
    await page.waitForURL(`${BFF}/signup/passkey`);
    await expect(page.locator("#passkey-name")).toHaveValue("Linux");
    const session = await page.request.get(`${BFF}/auth/session`);
    expect(((await session.json()) as { username: string }).username).toBe(email);

    await addPasskeyOnScreen(page, name);
    const identities = await identityIds(email);
    expect(identities).toHaveLength(1);
    const identityId = identities[0] as string;
    const credentials = await kratosPasskeys(identityId);
    expect(credentials).toHaveLength(1);
    const saved = [{ credentialId: credentials[0] as string, name }];
    expect(passkeyNames(identityId)).toEqual(saved);

    // C-55: no recovery codes, so no band on the home screen.
    await page.getByRole("link", { name: "はじめる" }).click();
    await page.waitForURL(`${BFF}/`);
    await expect(page.getByText("リカバリーコード残り")).toHaveCount(0);

    // Emumet refuses another name for a credential Kratos already has, and keeps the saved one.
    const cookie = `ory_kratos_session=${await kratosSessionValue(page.context())}`;
    const refused = await fetch(`${EMUMET}/api/v1/auth/settings/authorize`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await ownerToken(page)}`, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ op: "passkey_add", passkey: { credential_id: credentials[0], name: "別の名前" } }),
    });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("credential_exists");
    expect(passkeyNames(identityId)).toEqual(saved);
  });

  // The holder of an authenticator app: real-totp/auth-passkey-totp.spec.ts.
  test("AU-3 リカバリーコードのある人も、passkey なら 2 段目なしでログインする", async ({ page }) => {
    const email = `au3-${rand()}@u3-e2e.example`;
    await createIdentity(email);
    await kratosLogin(page, email);
    await spaLogin(page);
    await addAuthenticator(page);
    await page.goto(`${BFF}/signup/passkey`);
    await addPasskeyOnScreen(page, "AU-3");
    await setUpRecoveryCodes(page.context());
    expect((await page.request.post(`${BFF}/auth/logout`, { headers: ORIGIN })).status()).toBe(200);

    await page.goto(`${BFF}/login`);
    await page.getByRole("button", { name: "passkey でログイン", exact: true }).click();
    await page.waitForURL(`${BFF}/`);
    expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(200);
    expect(((await (await page.request.get(`${BFF}/auth/login/next`)).json()) as { next: string }).next).toBe("authorize");
  });
});
