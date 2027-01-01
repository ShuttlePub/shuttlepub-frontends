import { type APIResponse, type Page, type Response } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import { BFF, grantInstanceRole, record } from "../support/stack.ts";
import { graphql, newUser } from "../support/world.ts";

// GA-2 (admin-not-found-web): a real BFF in real mode, Kratos, Hydra, Keto and Emumet. /admin is a 404 for the people who are not
// confirmed ADMINs (D125) and the emumet-web 404 page says 「ページが見つかりません」 everywhere. Every scenario has its own browser context.
//
// The SSR answer is inspected as it was sent (status and the initial Model of the <template-state> element), not only the DOM after
// hydration. Before a document is requested, the premise about the person is checked through the BFF (the preparation, not the document's SSR).

const NOT_FOUND_TEXT = "ページが見つかりません";
const ENGLISH_NOT_FOUND_TEXT = "Page not found.";

type Viewer = { readonly accountId: string; readonly instanceRoles: readonly string[]; readonly isAdmin: boolean };

/** The initial Model the SSR sent: the JSON in <template-state> (its text is HTML-escaped). */
function initialModel(html: string): any {
  const match = /<template-state[^>]*>([\s\S]*?)<\/template-state>/.exec(html);
  expect(match, "the SSR response has a <template-state> element").not.toBeNull();
  const text = (match as RegExpExecArray)[1]!
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  return JSON.parse(text);
}

/** The admin part of the initial Model: nothing of the admin screens was loaded (an empty AdminModel is allowed). */
function expectNothingLoaded(model: any): void {
  const admin = model.admin;
  expect(admin.gate.tag, "gate").toBe("NotLoaded");
  expect(admin.webhook.tag, "webhook").toBe("NotLoaded");
  expect(admin.notifications, "notifications").toEqual([]);
  expect(admin.failures, "failures").toEqual([]);
}

async function viewerOf(page: Page): Promise<Viewer> {
  return (await graphql(page, "query { viewer { accountId instanceRoles isAdmin } }")).viewer as Viewer;
}

/** The premise of a signed-in person: the BFF session is theirs (`username` is the e-mail of the Kratos identity) and Emumet knows these roles. */
async function expectSignedIn(page: Page, email: string, roles: readonly string[], isAdmin: boolean): Promise<Viewer> {
  const session = await page.request.get(`${BFF}/auth/session`);
  expect(session.status(), "/auth/session").toBe(200);
  expect(((await session.json()) as { username: string }).username).toBe(email);
  const viewer = await viewerOf(page);
  expect([...viewer.instanceRoles], "instanceRoles").toEqual([...roles]);
  expect(viewer.isAdmin, "isAdmin").toBe(isAdmin);
  return viewer;
}

async function expectSignedOut(page: Page): Promise<void> {
  expect((await page.request.get(`${BFF}/auth/session`)).status(), "/auth/session without a session").toBe(401);
}

async function expectNotFoundPage(page: Page): Promise<void> {
  await expect(page.locator("h1").first()).toHaveText("404");
  await expect(page.locator("h1 + p").first()).toHaveText(NOT_FOUND_TEXT);
  await expect(page.getByText(ENGLISH_NOT_FOUND_TEXT)).toHaveCount(0);
}

/** Opens `path` as a navigation, lets the page settle (hydration and its requests) and returns the SSR response. */
async function open(page: Page, path: string): Promise<Response> {
  const response = await page.goto(path, { waitUntil: "networkidle" });
  expect(response, `navigation to ${path}`).not.toBeNull();
  return response as Response;
}

async function expectNoAdminLead(page: Page): Promise<void> {
  await expect(page.getByTestId("admin-page")).toHaveCount(0);
  await expect(page.locator("#notification-bell")).toHaveCount(0);
  await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
}

/** A 404 of the admin area: the status, the page and, for a person without a confirmed ADMIN, an initial Model with nothing of the admin screens. */
async function expectAdminNotFound(page: Page, path: string): Promise<void> {
  const response = await open(page, path);
  expect(response.status(), `${path} status`).toBe(404);
  expectNothingLoaded(initialModel(await response.text()));
  await expectNotFoundPage(page);
  await expectNoAdminLead(page);
}

test.describe("GA-2 /admin は ADMIN と確かめられた人にだけ存在する", () => {
  test("GA-2a 未ログイン: /admin の範囲はどれも 404。/login へ送られず、管理の導線はない", async ({ page }) => {
    await expectSignedOut(page);
    for (const path of ["/admin/registration", "/admin", "/admin/x/y"]) {
      await expectAdminNotFound(page, path);
      expect(new URL(page.url()).pathname, `${path}: no redirect (to /login)`).toBe(path);
    }
    await expectSignedOut(page);
    record("admin-not-found:GA-2a", { statuses: [404, 404, 404], redirected: false });
  });

  test("GA-2b admin でない人: /admin/registration・/admin/webhook は 404 で、管理の導線はない。/ は 200", async ({ page }) => {
    const user = await newUser(page, "ga2b");
    await expectSignedIn(page, user.email, [], false);
    for (const path of ["/admin/registration", "/admin/webhook"]) await expectAdminNotFound(page, path);
    expect((await open(page, "/")).status()).toBe(200);
    await expectNoAdminLead(page);
    record("admin-not-found:GA-2b", { statuses: [404, 404], home: 200 });
  });

  test("GA-2c moderator: 管理者ではないので /admin/registration・/admin/webhook は 404 で、管理の導線はない。/ は 200", async ({ page }) => {
    const user = await newUser(page, "ga2c");
    const { accountId } = await viewerOf(page);
    await grantInstanceRole(accountId, "moderators");
    await expectSignedIn(page, user.email, ["MODERATOR"], false);
    for (const path of ["/admin/registration", "/admin/webhook"]) await expectAdminNotFound(page, path);
    expect((await open(page, "/")).status()).toBe(200);
    await expectNoAdminLead(page);
    record("admin-not-found:GA-2c", { statuses: [404, 404], home: 200 });
  });

  test("GA-2d admin (対照): 実在する管理画面は 200 で gate を持ち、実在しない /admin・/admin/registration/x は 404", async ({ page }) => {
    const user = await newUser(page, "ga2d");
    const { accountId } = await viewerOf(page);
    await grantInstanceRole(accountId, "admins");
    const viewer = await expectSignedIn(page, user.email, ["ADMIN"], true);
    expect(viewer.accountId).toBe(accountId);
    const gate = (await graphql(page, "query { registrationGate { revision } }")).registrationGate as { revision: number };
    expect(typeof gate.revision, "the registration gate can be read").toBe("number");

    const response = await open(page, "/admin/registration");
    expect(response.status(), "/admin/registration").toBe(200);
    const model = initialModel(await response.text());
    expect(model.admin.gate.tag, "gate").toBe("Loaded");
    expect(JSON.stringify(model.admin.gate.values), "the gate carries the override state").toContain("overrideActive");
    await expect(page.getByTestId("admin-page")).toBeVisible();
    await expect(page.locator('a[href="/admin/registration"]')).not.toHaveCount(0);

    // The browser may normalise the encoded URL, so the request is made as it is.
    const encoded: APIResponse = await page.request.get(`${BFF}/%61dmin/registration`);
    expect(encoded.status(), "/%61dmin/registration").toBe(200);
    expect(initialModel(await encoded.text()).admin.gate.tag).toBe("Loaded");

    for (const path of ["/admin", "/admin/registration/x"]) {
      const notFound = await open(page, path);
      expect(notFound.status(), `${path} status`).toBe(404);
      expect(initialModel(await notFound.text()).admin.gate.tag, `${path}: no gate is read for a page that does not exist`).toBe("NotLoaded");
      await expectNotFoundPage(page);
    }
    record("admin-not-found:GA-2d", { registration: 200, encoded: 200, admin: 404, unknown: 404 });
  });

  test("GA-2e 範囲外 (未ログイン): Route にならない URL は 404 で「ページが見つかりません」。/ は 200", async ({ page }) => {
    await expectSignedOut(page);
    for (const path of ["/visual-route-not-found", "/settings/"]) {
      const response = await open(page, path);
      expect(response.status(), `${path} status`).toBe(404);
      expectNothingLoaded(initialModel(await response.text()));
      await expectNotFoundPage(page);
    }
    const home = await open(page, "/");
    expect(home.status()).toBe(200);
    expectNothingLoaded(initialModel(await home.text()));
    await expectSignedOut(page);
    record("admin-not-found:GA-2e:signed-out", { statuses: [404, 404], home: 200 });
  });

  test("GA-2e 範囲外 (admin でない人): Route にならない URL は 404 で「ページが見つかりません」。/ と /settings は 200", async ({ page }) => {
    const user = await newUser(page, "ga2e");
    await expectSignedIn(page, user.email, [], false);
    for (const path of ["/visual-route-not-found", "/settings/"]) {
      const response = await open(page, path);
      expect(response.status(), `${path} status`).toBe(404);
      expectNothingLoaded(initialModel(await response.text()));
      await expectNotFoundPage(page);
    }
    for (const path of ["/", "/settings"]) {
      const known = await open(page, path);
      expect(known.status(), `${path} status`).toBe(200);
      expectNothingLoaded(initialModel(await known.text()));
    }
    record("admin-not-found:GA-2e:non-admin", { statuses: [404, 404], home: 200, settings: 200 });
  });
});
