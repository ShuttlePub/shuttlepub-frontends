import type { APIRequestContext, APIResponse, Browser, Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import { BFF, createIdentity, rand, record } from "../support/stack.ts";
import { mailCount, mailbox, mailsTo } from "../support/mail.ts";
import { addAuthenticator, identityIds, kratosPasskeys } from "../support/passkey.ts";
import { permitReset } from "../support/permit-reset.ts";
import { openRegistration } from "../support/registration.ts";
import { permitCount, sourcePasses, sourceReset } from "../support/source-reset.ts";

// Registration by mail code through the real BFF, Emumet, Kratos and mailpit (plan 6.3: AU-5 with AU-8b, RD-1, A-G7).
// Only what needs the real parts is here: the resend rules of A-G7 are in bff/auth-registration.test.ts, and the count
// of concurrent sends also in Emumet's own database tests.

const ORIGIN = { Origin: BFF };
const NOTICE = "このアドレスは登録済みです";
const WRONG = "コードが正しくないか、期限が切れています";

const address = (label: string): string => `${label}-${rand()}@u3-e2e.example`;

const post = (request: APIRequestContext, path: string, data: Record<string, unknown>): Promise<APIResponse> =>
  request.post(`${BFF}${path}`, { headers: ORIGIN, data });
const register = (request: APIRequestContext, email: string): Promise<APIResponse> => post(request, "/auth/registration/code", { email, then: "done" });
const stateOf = async (response: APIResponse): Promise<string> => {
  expect(response.status()).toBe(200);
  return ((await response.json()) as { state: string }).state;
};

/** The lengths of the procedure cookie a send sets. */
const procedureCookieLengths = (response: APIResponse): number[] =>
  response.headersArray().filter((header) => header.name.toLowerCase() === "set-cookie" && header.value.startsWith("emumet_auth_registration=")).map((header) => header.value.length);

async function startSignup(page: Page, email: string, button: "passkey で作る" | "メールで作る"): Promise<void> {
  await page.goto(`${BFF}/signup`);
  await page.locator("#signup-email").fill(email);
  await page.getByRole("button", { name: button, exact: true }).click();
  await expect(page.locator("#signup-code")).toBeVisible();
}

/** A registration by mail code up to the accepted code: the identity exists and the tab is signed in. */
async function registerByCode(page: Page, email: string, button: "passkey で作る" | "メールで作る"): Promise<void> {
  const box = await mailbox(email);
  await startSignup(page, email, button);
  await page.locator("#signup-code").fill(await box.next("registration"));
  await page.getByRole("button", { name: button === "メールで作る" ? "作る" : "次へ", exact: true }).click();
  await page.waitForURL(button === "メールで作る" ? `${BFF}/signup/done` : `${BFF}/signup/passkey`);
}

/** `use` in a signed-out browser of its own. */
async function inNewBrowser(browser: Browser, use: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ locale: "ja-JP" });
  try {
    await use(await context.newPage());
  } finally {
    await context.close();
  }
}

test.describe("メールのコードの新規登録", () => {
  test.beforeAll(({ browser }) => openRegistration(browser));

  test("AU-5 C-60 メールで作る → C-66 → C-65。件名は「新規登録の確認コード」で identity は 1 つ", async ({ page }) => {
    const email = address("au5");
    await registerByCode(page, email, "メールで作る");
    await expect(page.getByRole("heading", { name: "アカウントができました" })).toBeVisible();
    const session = await page.request.get(`${BFF}/auth/session`);
    expect(((await session.json()) as { username: string }).username).toBe(email);
    expect(await identityIds(email)).toHaveLength(1);
    await page.getByRole("link", { name: "はじめる" }).click();
    await page.waitForURL(`${BFF}/`);
    await expect(page.getByText("リカバリーコード残り")).toHaveCount(0);
  });

  test("RD-1 登録済みのアドレスは、同じ画面と応答で、コードの代わりに案内のメールが 1 通届く", async ({ browser }) => {
    const made = address("rdm");
    const left = address("rdl");
    await inNewBrowser(browser, (tab) => registerByCode(tab, made, "メールで作る"));
    // C-63: the passkey dialog is open, and the person leaves.
    await inNewBrowser(browser, async (tab) => {
      await addAuthenticator(tab, { presence: false });
      await registerByCode(tab, left, "passkey で作る");
      const options = tab.waitForResponse(`${BFF}/auth/passkey/options`);
      await tab.getByRole("button", { name: "登録を始める", exact: true }).click();
      expect((await options).status()).toBe(200);
    });
    expect(await kratosPasskeys((await identityIds(left))[0] as string)).toEqual([]);

    const cases = [
      { email: made, button: "メールで作る", submit: "作る" },
      { email: left, button: "passkey で作る", submit: "次へ" },
    ] as const;
    for (const { email, button, submit } of cases) {
      const identities = await identityIds(email);
      expect(identities).toHaveLength(1);
      // The registration code was the mail of this minute.
      permitReset(email);
      await inNewBrowser(browser, async (tab) => {
        await startSignup(tab, email, button);
        await expect.poll(() => mailCount(email)).toBe(2);
        const notices = (await mailsTo(email)).filter((mail) => mail.subject === NOTICE);
        expect(notices).toHaveLength(1);
        expect(notices[0]!.text).not.toMatch(/\b\d{6}\b/);
        await tab.locator("#signup-code").fill("000000");
        await tab.getByRole("button", { name: submit, exact: true }).click();
        await expect(tab.locator("form")).toContainText(WRONG);
        expect(await identityIds(email)).toEqual(identities);
        // The notice used the mail of this minute: a login code for the address has to wait.
        expect(await stateOf(await post(tab.request, "/auth/login/code", { email }))).toBe("wait");
      });
    }

    // Two addresses of the same length, one registered: the answers and the cookies cannot be told apart.
    const registered = address("rds");
    await createIdentity(registered);
    const answers: unknown[] = [];
    for (const email of [registered, address("rdu")]) {
      const context = await browser.newContext();
      try {
        const response = await register(context.request, email);
        answers.push({ status: response.status(), body: await response.json(), cookies: procedureCookieLengths(response) });
      } finally {
        await context.close();
      }
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ status: 200, body: { state: "sent" }, cookies: [expect.any(Number)] });
  });

  test("A-G7 1 つの送信元の初回の登録は 1 時間に 20 回まで", async ({ playwright }) => {
    test.setTimeout(180_000);
    const clients: APIRequestContext[] = [];
    const client = async (): Promise<APIRequestContext> => {
      const made = await playwright.request.newContext();
      clients.push(made);
      return made;
    };
    const first = async (email: string): Promise<{ email: string; request: APIRequestContext }> => {
      const request = await client();
      expect(await stateOf(await register(request, email))).toBe("sent");
      return { email, request };
    };
    try {
      // Start from no pass of this source (the earlier tests registered from it).
      await first(address("ag7s"));
      sourceReset();

      const passed: { email: string; request: APIRequestContext }[] = [];
      for (let batch = 0; batch < 19; batch += 5) {
        passed.push(...(await Promise.all(Array.from({ length: Math.min(5, 19 - batch) }, () => first(address("ag7"))))));
      }
      // The 20th and the 21st at the same time: one of them passes.
      const last = await Promise.all([first(address("ag7")), first(address("ag7"))]);
      expect(sourcePasses()).toBe(20);
      const permitted = last.filter((sent) => permitCount(sent.email) === 1);
      const limited = last.filter((sent) => permitCount(sent.email) === 0);
      expect([permitted.length, limited.length]).toEqual([1, 1]);
      passed.push(permitted[0]!);
      for (const { email } of passed) await expect.poll(() => mailCount(email), { timeout: 30_000 }).toBe(1);
      expect(await mailCount(limited[0]!.email)).toBe(0);
      record("auth:A-G7", { firstSends: 21, passed: 20 });
      sourceReset();
    } finally {
      await Promise.all(clients.map((made) => made.dispose()));
    }
  });
});
