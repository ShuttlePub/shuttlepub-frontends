import { readFileSync } from "node:fs";
import { expect, test } from "../../support/audit.ts";
import { addAuthenticator } from "../../support/passkey.ts";
import { BFF, KRATOS_ADMIN } from "../../support/stack.ts";
import { holderFile, type TotpHolder } from "../../support/totp-holder.ts";

// AU-3 for an identity with an authenticator app (D145). In the TOTP runner the holder comes from run.sh in the
// environment; on the host from the file the holder project wrote.
test("AU-3 認証アプリのある人も、passkey なら 2 段目なしでログインする", async ({ page }) => {
  const holder = JSON.parse(process.env.E2E_TOTP_HOLDER ?? readFileSync(holderFile, "utf8")) as TotpHolder;
  const identity = await fetch(`${KRATOS_ADMIN}/admin/identities/${holder.identityId}`);
  expect(identity.status).toBe(200);
  expect(Object.keys(((await identity.json()) as { credentials: Record<string, unknown> }).credentials)).toEqual(expect.arrayContaining(["passkey", "totp"]));

  await (await addAuthenticator(page)).add(holder.credential);
  await page.goto(`${BFF}/login`);
  await page.getByRole("button", { name: "passkey でログイン", exact: true }).click();
  await page.waitForURL(`${BFF}/`);

  const session = await page.request.get(`${BFF}/auth/session`);
  expect(session.status()).toBe(200);
  expect(((await session.json()) as { username: string }).username).toBe(holder.email);
  expect(((await (await page.request.get(`${BFF}/auth/login/next`)).json()) as { next: string }).next).toBe("authorize");
  const assurance = await page.request.get(`${BFF}/auth/assurance`);
  expect(assurance.status()).toBe(200);
  expect(await assurance.json()).toMatchObject({ second_step_methods: ["totp"], second_step_pending: false });
});
