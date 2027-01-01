import type { APIResponse, Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import { BFF, activeKratosSessions, createIdentity, kratosWhoami, rand, record, sleep } from "../support/stack.ts";
import { mailbox } from "../support/mail.ts";
import { permitReset } from "../support/permit-reset.ts";
import { setUpTotp } from "../support/lookup-identity.ts";
import { kratosLogin, kratosSessionValue, loginWithForm, sendCodeWithForm } from "../support/world.ts";

// The mail code login through the real BFF, Emumet (auth mail), Kratos and mailpit (plan 6.2: AU-1, AU-7, AE-RL, V3,
// C51-N, A-6).

const ORIGIN = { Origin: BFF };
const SENDER = "Emumet <no-reply@emumet.e2e.example>";

const post = (page: Page, path: string, data: Record<string, unknown>): Promise<APIResponse> => page.request.post(`${BFF}${path}`, { headers: ORIGIN, data });
const answer = async (response: APIResponse): Promise<{ status: number; body: unknown }> => ({ status: response.status(), body: await response.json() });
/** A six digit code that is not the mailed one. */
const wrong = (code: string): string => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

test.describe("メールのコードのログイン", () => {
  test("AU-1 C-50 → C-51 (差出人と注記) → ログイン。件名は「ログインコード」で /auth/session は 200", async ({ page }) => {
    const email = `au1-${rand()}@u3-e2e.example`;
    await createIdentity(email);
    await page.goto(`${BFF}/login`);
    const code = await sendCodeWithForm(page, email);
    await expect(page.getByRole("heading", { name: "メールのコード" })).toBeVisible();
    await expect(page.locator("form")).toContainText(`${SENDER} から`);
    await expect(page.locator("form")).toContainText("このコードは Emumet (localhost:3000) の画面にだけ入力してください");
    await page.locator("#login-code").fill(code);
    await page.getByRole("button", { name: "ログイン", exact: true }).click();
    await page.waitForURL(`${BFF}/`);
    const session = await page.request.get(`${BFF}/auth/session`);
    expect(((await session.json()) as { username: string }).username).toBe(email);
  });

  test("AU-7 password のログインの経路はない (404)", async ({ page }) => {
    const response = await post(page, "/auth/login", { identifier: `au7-${rand()}@u3-e2e.example`, password: "not-used" });
    expect(response.status()).toBe(404);
  });

  test("AE-RL 同じブラウザで 2 回ログインすると、前の Kratos session は失効する (whoami 401)", async ({ page }) => {
    const email = `aerl-${rand()}@u3-e2e.example`;
    const identityId = await createIdentity(email);
    await kratosLogin(page, email);
    const first = await kratosSessionValue(page.context());
    expect(await kratosWhoami(first)).toEqual({ status: 200, identityId });
    permitReset(email);
    await kratosLogin(page, email);
    const second = await kratosSessionValue(page.context());
    expect(second).not.toBe(first);
    expect(await kratosWhoami(first)).toEqual({ status: 401, identityId: null });
    expect(await kratosWhoami(second)).toEqual({ status: 200, identityId });
    expect(await activeKratosSessions(identityId)).toBe(1);
  });

  test("V3 送信と提出の応答は、登録済み・未登録・予約のアドレスで同じ", async ({ page, browser }) => {
    const registered = `v3-${rand()}@u3-e2e.example`;
    await createIdentity(registered);
    const addresses = { registered, unregistered: `v3-${rand()}@u3-e2e.example`, reserved: `v3-${rand()}@registration-canary.invalid` };
    const box = await mailbox(registered);
    const sends: Record<string, unknown> = {};
    const submits: Record<string, unknown> = {};
    for (const [name, email] of Object.entries(addresses)) {
      const context = await browser.newContext({ locale: "ja-JP" });
      try {
        const tab = await context.newPage();
        sends[name] = await answer(await post(tab, "/auth/login/code", { email }));
        const code = name === "registered" ? wrong(await box.next("login")) : "000000";
        submits[name] = await answer(await post(tab, "/auth/login/code/verify", { email, code }));
      } finally {
        await context.close();
      }
    }
    const sent = { status: 200, body: { state: "sent", from: SENDER } };
    const invalid = { status: 400, body: { error: "invalid_code" } };
    expect(sends).toEqual({ registered: sent, unregistered: sent, reserved: sent });
    expect(submits).toEqual({ registered: invalid, unregistered: invalid, reserved: invalid });
  });

  test("C51-N C-51 は、TOTP のある人・ない人・未登録のアドレスで同じ画面", async ({ page, browser }) => {
    const [totp, plain, unknown] = [`c51t-${rand()}@u3-e2e.example`, `c51p-${rand()}@u3-e2e.example`, `c51u-${rand()}@u3-e2e.example`];
    await createIdentity(totp);
    await createIdentity(plain);
    await kratosLogin(page, totp);
    await setUpTotp(page.context());
    permitReset(totp);

    const screens: Record<string, string> = {};
    for (const [name, email] of Object.entries({ totp, plain, unknown })) {
      const context = await browser.newContext({ locale: "ja-JP" });
      try {
        const tab = await context.newPage();
        await tab.goto(`${BFF}/login`);
        await tab.locator("#login-email").fill(email);
        await tab.getByRole("button", { name: "コードを送る", exact: true }).click();
        await expect(tab.locator("#login-code")).toBeVisible();
        // The countdown is the only part that depends on the moment of the capture.
        screens[name] = (await tab.locator("form").innerHTML()).replace(/\d:\d\d/g, "m:ss");
      } finally {
        await context.close();
      }
    }
    expect(screens["totp"]).toBe(screens["plain"]);
    expect(screens["unknown"]).toBe(screens["plain"]);
  });

  test("A-6 誤りを 5 回の後の 6 回目も同じ誤り。61 秒後の再送の新しいコードで入れる", async ({ page }) => {
    const email = `a6-${rand()}@u3-e2e.example`;
    await createIdentity(email);
    const box = await mailbox(email);
    expect((await post(page, "/auth/login/code", { email })).status()).toBe(200);
    const sentAt = Date.now();
    const first = await box.next("login");
    const answers: unknown[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) answers.push(await answer(await post(page, "/auth/login/code/verify", { email, code: wrong(first) })));
    expect(answers).toEqual(Array(6).fill({ status: 400, body: { error: "invalid_code" } }));

    await sleep(Math.max(0, sentAt + 61_000 - Date.now()));
    const resent = await post(page, "/auth/login/code/resend", { email });
    expect(((await resent.json()) as { state: string }).state).toBe("sent");
    const second = await box.next("login");
    const accepted = await post(page, "/auth/login/code/verify", { email, code: second });
    expect(accepted.status()).toBe(200);
    record("auth:A-6", { wrongAnswers: 6, resentAfterSeconds: 61, accepted: 200 });
  });

  test("RT-4 再開の cookie がなければ、ログインの後は / に着く", async ({ page }) => {
    const email = `rt4-${rand()}@u3-e2e.example`;
    await createIdentity(email);
    await page.goto(`${BFF}/login`);
    await loginWithForm(page, email);
    await page.waitForURL(`${BFF}/`);
  });
});
