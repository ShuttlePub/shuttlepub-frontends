// Behavioural checks for apps/emumet-web's username screens that a screenshot cannot prove.
//
//   bun visual/screens/emumet-verify.ts
//
// Needs the built app (visual/build.sh ../emumet-web) and Playwright Chromium, like the capture driver.
//
//  1. Hydration of every state: the server renders each fixture of App.Fixtures (create modal: every verdict,
//     host unknown / failed, confirmation, pending, error banner; detail: set / unset / no display name / no
//     profile, set dialog in every step; help; login; settings...) as the SSR page. The browser must resume it
//     without touching the DOM (before/after hydration identical, apart from the dialog being opened and the
//     serialized state being consumed) and without any error, also after the session / data answers arrive.
//  2. Dialog behaviour with the keyboard: opening moves the focus into the dialog, Tab / Shift+Tab never leave it,
//     the page behind is blocked, Escape goes back one step / closes, and the focus returns to the opener.
//     The (?) next to the label is a real link to the help page.
//  3. The same-tab detour of the link consent (flow A): from the consent screen's "Profile を作成" without a session,
//     the login keeps the consent URL, the login returns to the create screen (with the same return_to), and only a
//     successful creation goes back to the consent URL. The challenge contains "=" like Hydra's real ones.
//  4. The link management (flow B, mock B v3) at both widths: every external link opens a new tab with
//     rel="noopener noreferrer"; b1 -> b3 -> b5 and back keep the URL and move the focus; the unlink confirmation is a
//     real modal driven by the keyboard (Tab stays inside, Escape goes back to b3 and to its opener); the supplements
//     that the mock only had as title (suspended band, unlink confirmation, "要求なし") open and close by tapping
//     on the 390-wide touch screen, with aria-expanded / aria-controls; window focus and visibilitychange re-fetch the list;
//     when the first load of the list fails the band "読み込めませんでした" stays while "再試行" (disabled + spinning) fetches
//     again, the list replaces it on success, and a failed re-fetch after the list was read shows no band.
//     (SSR resume of b1 / b3 / b5 is part of 1: App.Fixtures has their states.)
import { isAbsolute, resolve } from "node:path";
import { chromium, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { startBooskiffStub } from "./booskiff-stub.ts";
import { FIXED_TIME, MOCK_IDENTIFIER, MOCK_PASSWORD } from "./cases.ts";
import { startApp, type AppServer } from "./servers.ts";

type ServerModule = {
  fixtureList: { id: string; path: string }[];
  renderFixture: (id: string) => () => string;
};

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

function normalize(html: string): string {
  return html
    .replace(/<template-state[\s\S]*?<\/template-state>/g, "")
    .replace(/ open=""/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function verifyHydration(browser: Browser, frontendRoot: string) {
  const app = resolve(frontendRoot, "apps/emumet-web");
  const dist = resolve(app, "dist");
  const server = (await import(resolve(dist, "server.js"))) as ServerModule;
  const theme = await Bun.file(Bun.resolveSync("@shuttlepub/design-tokens/theme.js", app)).text();
  const assets: Record<string, { body: string | ArrayBuffer; type: string }> = {
    "/app.js": { body: await Bun.file(resolve(dist, "app.js")).arrayBuffer(), type: "application/javascript" },
    "/style.css": { body: await Bun.file(resolve(dist, "style.css")).arrayBuffer(), type: "text/css" },
    "/theme.js": { body: theme, type: "application/javascript" },
  };
  const htmlByPath = new Map<string, string>();
  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const asset = assets[pathname];
      if (asset) return new Response(asset.body, { headers: { "content-type": asset.type } });
      const html = htmlByPath.get(pathname);
      return html === undefined ? new Response("not found", { status: 404 }) : new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  const origin = `http://127.0.0.1:${http.port}`;
  let checked = 0;
  try {
    expect(server.fixtureList.length).toBeGreaterThan(30);
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({
        baseURL: origin, viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", colorScheme: "dark", serviceWorkers: "block",
      });
      try {
        for (const fixture of server.fixtureList) {
          htmlByPath.set(fixture.path, server.renderFixture(fixture.id)());
          await verifyFixture(context, fixture, viewport.name);
          checked++;
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    http.stop(true);
  }
  console.info(`OK hydration: ${checked} state x viewport combinations resume without DOM changes or errors`);
}

async function verifyFixture(context: BrowserContext, fixture: { id: string; path: string }, viewport: string) {
  const label = `${fixture.id} (${viewport})`;
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`Console: ${message.text()}`);
  });
  let release!: () => void;
  const appGate = new Promise<void>((done) => { release = done; });
  let releaseNetwork!: () => void;
  const networkGate = new Promise<void>((done) => { releaseNetwork = done; });
  let sessionRequested = false;
  await page.route("**/app.js", async (route) => {
    await appGate;
    await route.continue();
  });
  await page.route("**/auth/session", async (route) => {
    sessionRequested = true;
    await networkGate;
    await route.fulfill({ status: 200, json: { authenticated: true, username: MOCK_IDENTIFIER } });
  });
  await page.route("**/graphql", async (route) => {
    await networkGate;
    await route.fulfill({ status: 200, json: { errors: [{ message: "fixture backend offline", extensions: { code: "TEMPORARILY_UNAVAILABLE" } }] } });
  });
  try {
    await page.goto(fixture.path, { waitUntil: "commit" });
    await page.waitForFunction(() => document.querySelector('script[src="/app.js"]') !== null);
    const before = normalize(await page.evaluate(() => document.querySelector("main#app")?.innerHTML ?? ""));
    expect(before.length, `${label}: SSR page has content`).toBeGreaterThan(50);
    release();
    await expect.poll(() => sessionRequested, { message: `${label}: the client resumed and asked for the session` }).toBe(true);
    const after = normalize(await page.evaluate(() => document.querySelector("main#app")?.innerHTML ?? ""));
    if (after !== before) {
      let at = 0;
      while (at < before.length && before[at] === after[at]) at++;
      throw new Error(`${label}: hydration changed the DOM at ${at}\n  SSR : ...${before.slice(Math.max(0, at - 80), at + 160)}\n  DOM : ...${after.slice(Math.max(0, at - 80), at + 160)}`);
    }
    releaseNetwork();
    // The session / data answers re-render the page against the hydrated DOM; a mismatch throws here.
    await page.waitForTimeout(600);
    await expect(page.locator("main#app")).toHaveCount(1);
    expect(errors, `${label}: browser errors`).toEqual([]);
  } finally {
    release();
    releaseNetwork();
    await page.close();
  }
}

async function login(context: BrowserContext, origin: string) {
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/login`, { waitUntil: "networkidle" });
    const status = await page.evaluate(async (credentials) => {
      const response = await fetch("/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(credentials),
      });
      return response.status;
    }, { identifier: MOCK_IDENTIFIER, password: MOCK_PASSWORD });
    expect(status, "mock login").toBe(200);
  } finally {
    await page.close();
  }
}

const insideDialog = (page: Page) => page.evaluate(() => {
  const dialog = document.querySelector("dialog[open]");
  return !!dialog && !!document.activeElement && dialog.contains(document.activeElement);
});

async function expectFocusTrapped(page: Page, label: string) {
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let index = 0; index < 14; index++) {
      await page.keyboard.press(key);
      expect(await insideDialog(page), `${label}: ${key} #${index + 1} keeps the focus inside the dialog`).toBe(true);
    }
  }
}

async function expectBackgroundBlocked(page: Page, label: string) {
  const blocked = await page.evaluate(() => {
    const dialog = document.querySelector("dialog[open]");
    // A modal dialog sits in the top layer: the nav behind it must not be reachable by pointer or focus.
    const atNav = document.elementFromPoint(8, 8);
    return {
      modal: !!dialog && dialog.matches(":modal"),
      pointerHitsDialog: !!atNav && !!atNav.closest("dialog"),
    };
  });
  expect(blocked.modal, `${label}: the dialog is a real modal (showModal)`).toBe(true);
  expect(blocked.pointerHitsDialog, `${label}: the page behind does not receive pointer input`).toBe(true);
}

async function verifyDialogs(browser: Browser, frontendRoot: string) {
  const core = startBooskiffStub();
  const server: AppServer = await startApp(frontendRoot, "Emumet", core.url);
  try {
    await server.waitUntilReady();
    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({
        baseURL: server.url, viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block",
      });
      try {
        await login(context, server.url);
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        await page.clock.setFixedTime(new Date(FIXED_TIME));
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(`Console: ${message.text()}`);
        });
        await verifyListSpacing(page, `list (${viewport.name})`, viewport.name === "desktop");
        await verifyCreateDialog(page, `create (${viewport.name})`);
        await verifySetDialog(page, `set (${viewport.name})`);
        await verifyHelpLink(page, context, `help (${viewport.name})`);
        expect(errors, `dialogs ${viewport.name}: browser errors`).toEqual([]);
        console.info(`OK dialogs behave with the keyboard at ${viewport.name}`);
      } finally {
        await context.close();
      }
    }
    expect(await server.networkViolations()).toEqual([]);
  } finally {
    await server.stop();
    core.stop();
  }
}

async function verifyListSpacing(page: Page, label: string, desktop: boolean) {
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator('main a[href^="/accounts/acc_"]').first()).toBeVisible();
  const boxes = await page.evaluate(() => {
    const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const cards = [...document.querySelectorAll('main a[href^="/accounts/acc_"] > div')].map(rect);
    const plus = document.querySelector('a[href="/accounts/new"]');
    return { cards, plus: plus ? rect(plus) : null };
  });
  expect(boxes.cards.length, `${label}: the three seeded accounts`).toBeGreaterThanOrEqual(3);
  const [first, second] = boxes.cards as [typeof boxes.cards[number], typeof boxes.cards[number]];
  const gap = desktop ? second.left - first.right : second.top - first.bottom;
  expect(Math.round(gap), `${label}: the visible gap between the account cards (the bordered boxes, not their links; agreed mock: 12px desktop / 8px narrow)`).toBe(desktop ? 12 : 8);
  const lastRight = Math.max(...boxes.cards.map((card) => card.right));
  expect(Math.round(boxes.plus?.right ?? -1), `${label}: the "+" button ends at the cards' right edge`).toBe(Math.round(lastRight));
}

async function verifyCreateDialog(page: Page, label: string) {
  await page.goto("/", { waitUntil: "networkidle" });
  await expect(page.locator('main a[href="/accounts/acc_01"]')).toBeVisible();
  const opener = page.locator('a[href="/accounts/new"]');
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog[open]")).toBeVisible();
  await expect(page.locator("#new-account-name"), `${label}: the focus moves into the dialog`).toBeFocused();
  await expectBackgroundBlocked(page, label);
  await expectFocusTrapped(page, label);

  // Escape closes the input step and returns the focus to the "+" that opened it.
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(opener, `${label}: the focus returns to the opener`).toBeFocused();

  // Confirmation step: Create -> focus on "back"; Escape goes back one step, then closes.
  await page.keyboard.press("Enter");
  await expect(page.locator("#new-account-name")).toBeFocused();
  await page.locator("#new-account-name").fill("release-bot");
  await page.locator("#new-username").fill("release-bot");
  await expect(page.getByText("利用できます")).toBeVisible();
  const create = page.locator("dialog").getByRole("button", { name: "作成" });
  await create.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#username-confirm-id")).toContainText("@release-bot");
  await expect(page.locator("dialog button[data-initial-focus]"), `${label}: the confirmation focuses "back"`).toBeFocused();
  await expectFocusTrapped(page, `${label} confirmation`);
  await page.keyboard.press("Escape");
  await expect(page.locator("#new-account-name"), `${label}: Escape on the confirmation returns to the input`).toBeFocused();
  await expect(page.locator("#new-username")).toHaveValue("release-bot");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
}

async function verifySetDialog(page: Page, label: string) {
  await page.goto("/accounts/acc_02", { waitUntil: "networkidle" });
  await expect(page.getByText("ユーザー名が未設定です")).toBeVisible();
  const opener = page.getByRole("button", { name: "設定する" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("dialog[open]")).toBeVisible();
  await expect(page.locator("#set-username"), `${label}: the focus moves into the dialog`).toBeFocused();
  await expectBackgroundBlocked(page, label);
  await expectFocusTrapped(page, label);
  await page.locator("#set-username").fill("bob");
  await expect(page.getByText("利用できます")).toBeVisible();
  await page.locator("dialog").getByRole("button", { name: "設定", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#username-confirm-id")).toContainText("@bob");
  await expect(page.locator("dialog button[data-initial-focus]"), `${label}: the confirmation focuses "back"`).toBeFocused();
  await expectFocusTrapped(page, `${label} confirmation`);
  await page.keyboard.press("Escape");
  await expect(page.locator("#set-username"), `${label}: Escape on the confirmation returns to the input`).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.textContent ?? ""), `${label}: the focus returns to a "set" button`).toMatch(/設定/);
}

async function verifyHelpLink(page: Page, context: BrowserContext, label: string) {
  await page.goto("/accounts/new", { waitUntil: "networkidle" });
  await expect(page.locator("dialog[open]")).toBeVisible();
  const help = page.locator('dialog a[aria-label^="ユーザー名のヘルプ"]');
  await expect(help, `${label}: (?) is a link`).toHaveAttribute("href", "/help/username");
  await expect(help).toHaveAttribute("target", "_blank");
  await help.focus();
  await expect(help, `${label}: (?) is reachable by keyboard`).toBeFocused();
  const [popup] = await Promise.all([context.waitForEvent("page"), page.keyboard.press("Enter")]);
  await popup.waitForURL("**/help/username");
  expect(new URL(popup.url()).pathname).toBe("/help/username");
  await expect(popup.getByRole("heading", { name: "ユーザー名について" })).toBeVisible();
  await expect(popup.getByText("後から変更できません")).toBeVisible();
  await popup.close();
  await expect(page.locator("dialog[open]"), `${label}: the dialog and its input stay as they were`).toBeVisible();
}

async function verifyConsentReturn(browser: Browser, frontendRoot: string) {
  const core = startBooskiffStub();
  const server: AppServer = await startApp(frontendRoot, "Emumet", core.url);
  try {
    await server.waitUntilReady();
    const context = await browser.newContext({
      baseURL: server.url, viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block",
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const challenge = "abc_DEF-123=";
      const consentPath = `/oauth2/consent?consent_challenge=${challenge}`;
      // 1. The create screen (the BFF-generated link of the consent screen) without a session -> the login keeps the way back
      await page.goto(`/accounts/new?return_to=${encodeURIComponent(consentPath)}`, { waitUntil: "networkidle" });
      await expect.poll(() => new URL(page.url()).pathname, { message: "an unauthenticated visit goes to the login" }).toBe("/login");
      const login = new URL(page.url());
      expect(login.searchParams.get("return_to")).toBe(consentPath);
      expect(login.searchParams.get("then")).toBe("create");
      // 2. Logging in returns to the create screen with the same return_to (not straight to the consent)
      await page.locator('form input[type="email"]').fill(MOCK_IDENTIFIER);
      await page.locator('form input[type="password"]').fill(MOCK_PASSWORD);
      await page.locator('form button[type="submit"]').click();
      await expect.poll(() => new URL(page.url()).pathname, { message: "after the login the create screen opens" }).toBe("/accounts/new");
      expect(new URL(page.url()).searchParams.get("return_to")).toBe(consentPath);
      await expect(page.locator("#new-account-name")).toBeVisible();
      // 3. Creating the Profile goes back to the consent URL in the same tab
      await page.locator("#new-account-name").fill("release-bot");
      await page.locator("#new-username").fill("release-bot");
      await expect(page.getByText("利用できます")).toBeVisible();
      await page.locator("dialog").getByRole("button", { name: "作成" }).click();
      await expect(page.locator("#username-confirm-id")).toContainText("@release-bot");
      await page.locator("dialog").getByRole("button", { name: "作成" }).click();
      await expect.poll(() => new URL(page.url()).pathname, { message: "after the creation the consent opens" }).toBe("/oauth2/consent");
      expect(new URL(page.url()).search).toBe(`?consent_challenge=${challenge}`);
      await expect(page.locator("h1").first()).toBeVisible();
      expect(errors, "consent return: browser errors").toEqual([]);
      console.info("OK consent return: login -> create screen -> consent keeps the same tab and the challenge with '='");
    } finally {
      await context.close();
    }
    expect(await server.networkViolations()).toEqual([]);
  } finally {
    await server.stop();
    core.stop();
  }
}

async function verifyLinks(browser: Browser, frontendRoot: string) {
  const core = startBooskiffStub();
  const server: AppServer = await startApp(frontendRoot, "Emumet", core.url);
  try {
    await server.waitUntilReady();
    for (const viewport of VIEWPORTS) {
      const touch = viewport.name === "mobile";
      const context = await browser.newContext({
        baseURL: server.url, viewport: { width: viewport.width, height: viewport.height }, hasTouch: touch, isMobile: touch,
        deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC", colorScheme: "dark", reducedMotion: "reduce", serviceWorkers: "block",
      });
      const label = `links (${viewport.name})`;
      try {
        await login(context, server.url);
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(`Console: ${message.text()}`);
        });
        let listRequests = 0;
        let listSettled = 0;
        const isListRequest = (request: { url(): string; postData(): string | null }) =>
          request.url().endsWith("/graphql") && (request.postData() ?? "").includes("profileLinks");
        page.on("request", (request) => {
          if (isListRequest(request)) listRequests++;
        });
        page.on("requestfinished", (request) => {
          if (isListRequest(request)) listSettled++;
        });
        page.on("requestfailed", (request) => {
          if (isListRequest(request)) listSettled++;
        });
        // every list fetch started so far has finished (waitForLoadState("networkidle") returns at once once reached,
        // so it does not wait for a fetch started later; a re-fetch is skipped while one is in flight)
        const listFetchesSettled = (what: string) =>
          expect.poll(() => listSettled === listRequests, { message: `${label}: ${what}: the list fetches finish` }).toBe(true);
        const scenario = async (name: string) => {
          const response = await context.request.post(`${server.url}/__mock/links/scenario`, { data: { name } });
          expect(response.status(), `${label}: scenario ${name}`).toBe(204);
        };
        // tap on the touch screen, click with the mouse on the desktop
        const press = async (selector: string) => {
          const target = page.locator(selector);
          if (touch) await target.tap();
          else await target.click();
        };
        const expectToggles = async (key: string, text: string) => {
          const trigger = page.locator(`[data-note-trigger="${key}"]`);
          await expect(trigger, `${label}: ${key} trigger names its supplement`).toHaveAttribute("aria-controls", `links-note-${key}`);
          await expect(trigger).toHaveAttribute("aria-expanded", "false");
          await expect(page.locator(`#links-note-${key}`)).toBeHidden();
          await press(`[data-note-trigger="${key}"]`);
          await expect(trigger, `${label}: ${key} opens on ${touch ? "tap" : "click"}`).toHaveAttribute("aria-expanded", "true");
          await expect(page.locator(`#links-note-${key}`)).toBeVisible();
          await expect(page.locator(`#links-note-${key}`)).toHaveText(text);
          await press(`[data-note-trigger="${key}"]`);
          await expect(trigger).toHaveAttribute("aria-expanded", "false");
          await expect(page.locator(`#links-note-${key}`)).toBeHidden();
          // the keyboard opens it too
          await trigger.focus();
          await page.keyboard.press("Enter");
          await expect(trigger, `${label}: ${key} opens with the keyboard`).toHaveAttribute("aria-expanded", "true");
          await page.keyboard.press("Space");
          await expect(trigger).toHaveAttribute("aria-expanded", "false");
        };

        await scenario("cut");
        await page.goto("/accounts/acc_01", { waitUntil: "networkidle" });
        const section = page.getByTestId("links-section");
        await expect(section.locator("[data-link-row]").first()).toBeVisible();
        await press('[aria-controls="links-history"]');
        await expect(page.locator("#links-history")).toBeVisible();
        // external links (domains, relink): a new tab without opener / referrer
        const external = await section.locator('a[target="_blank"]').evaluateAll((links) => links.map((link) => ({ href: link.getAttribute("href"), rel: link.getAttribute("rel") })));
        expect(external.length, `${label}: the domains and the relink are links`).toBeGreaterThanOrEqual(7);
        for (const link of external) expect(link.rel, `${label}: ${link.href} opens without opener / referrer`).toBe("noopener noreferrer");
        expect(external.some((link) => link.href === "https://reader.example/connect"), `${label}: relink goes to the connect_url`).toBe(true);

        // Profile / メタデータ / 設定 (mock B v3): closed by default, opened by tap / click and by the keyboard
        for (const key of ["profile", "metadata", "settings"]) {
          const collapsed = page.getByTestId(`section-${key}`);
          await expect(collapsed, `${label}: ${key} is closed by default`).not.toHaveAttribute("open");
          await press(`[data-testid="section-${key}"] > summary`);
          await expect(collapsed, `${label}: ${key} opens on ${touch ? "tap" : "click"}`).toHaveAttribute("open");
          await collapsed.locator("summary").focus();
          await page.keyboard.press("Enter");
          await expect(collapsed, `${label}: ${key} closes with the keyboard`).not.toHaveAttribute("open");
        }
        await page.getByTestId("section-profile").locator("summary").click();
        await page.getByTestId("section-profile").getByRole("button", { name: "Edit", exact: true }).click();
        await expect(page.getByTestId("section-profile"), `${label}: the profile stays open while it is edited`).toHaveAttribute("open");
        await expect(page.getByTestId("section-profile").locator("textarea")).toBeVisible();

        // b1 -> b3 -> b5 -> b3 -> b1 without changing the URL
        await scenario("multi");
        await page.goto("/accounts/acc_01", { waitUntil: "networkidle" });
        await expect(section.locator("[data-link-row]")).toHaveCount(3);
        const url = page.url();
        await press("#link-open-link_03");
        await expect(page.getByTestId("link-detail")).toBeVisible();
        await expect(page.locator("#links-back"), `${label}: b3 focuses "back"`).toBeFocused();
        expect(page.url(), `${label}: b3 keeps the URL`).toBe(url);
        const detailLinks = await page.getByTestId("link-detail").locator('a[target="_blank"]').evaluateAll((links) => links.map((link) => link.getAttribute("rel")));
        expect(detailLinks.length).toBeGreaterThanOrEqual(3);
        for (const rel of detailLinks) expect(rel).toBe("noopener noreferrer");
        const opener = page.locator("#link-unlink");
        await opener.focus();
        await page.keyboard.press("Enter");
        await expect(page.locator("dialog[open]")).toBeVisible();
        expect(page.url(), `${label}: b5 keeps the URL`).toBe(url);
        expect(await insideDialog(page), `${label}: the focus moves into the confirmation`).toBe(true);
        await expectBackgroundBlocked(page, `${label} confirmation`);
        await expectFocusTrapped(page, `${label} confirmation`);
        await expectToggles("confirm-posts", "URL はそのまま。Gallery が応答する限り表示されます");
        await expectToggles("confirm-delete", "Gallery は過去の投稿を削除・取り消しできます");
        await page.keyboard.press("Escape");
        await expect(page.locator("dialog"), `${label}: Escape closes the confirmation`).toHaveCount(0);
        await expect(page.getByTestId("link-detail"), `${label}: and goes back one screen (b3)`).toBeVisible();
        await expect(opener, `${label}: the focus returns to "連携を解除"`).toBeFocused();
        await press("#links-back");
        await expect(section).toBeVisible();
        await expect(page.locator("#link-open-link_03"), `${label}: back to b1 focuses the row that was open`).toBeFocused();
        expect(page.url()).toBe(url);

        // 「要求なし」: the disabled toggle explains itself by tapping, not by title only
        await press("#link-open-link_02");
        await expect(page.locator("#link-private-link_02")).toBeDisabled();
        await expectToggles("private-reason", "要求なし");
        await press("#links-back");
        await expect(section).toBeVisible();
        // (a fetch in flight is not doubled: let the one "back" started finish first)
        await listFetchesSettled("back to b1");

        // window focus / visibilitychange (visible) re-fetch the list: a change made in another tab appears.
        // The event is sent again on each poll: the app may still be handling the previous response when the request
        // has finished, and it skips a re-fetch while a fetch is in flight.
        await scenario("cut");
        const before = listRequests;
        await expect
          .poll(
            async () => {
              await page.evaluate(() => window.dispatchEvent(new Event("focus")));
              return listRequests;
            },
            { message: `${label}: focus re-fetches the list` },
          )
          .toBeGreaterThan(before);
        await expect(page.locator("#link-open-link_04"), `${label}: the re-fetched list shows the other tab's change`).toBeVisible();
        await listFetchesSettled("after focus");
        const afterFocus = listRequests;
        await expect
          .poll(
            async () => {
              await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
              return listRequests;
            },
            { message: `${label}: visibilitychange (visible) re-fetches the list` },
          )
          .toBeGreaterThan(afterFocus);

        // J2: the first load of the list fails -> a band under the heading, "再試行" keeps the band, disables the button and spins
        // while the list is fetched again, and the list replaces the band once it is read.
        await scenario("load-fail");
        await page.goto("/accounts/acc_01", { waitUntil: "networkidle" });
        const band = page.getByTestId("links-load-failed");
        await expect(band, `${label}: the failed first load shows the band`).toBeVisible();
        await expect(band).toContainText("読み込めませんでした");
        await expect(section.locator("[data-link-row]")).toHaveCount(0);
        await expect(page.locator("#links-retry")).toBeEnabled();
        await listFetchesSettled("first load failed");
        await band.evaluate((element) => element.setAttribute("data-same-element", "yes"));
        let release: () => void = () => {};
        const held = new Promise<void>((resolveHeld) => {
          release = resolveHeld;
        });
        await page.route("**/graphql", async (route) => {
          if (isListRequest(route.request())) await held;
          await route.continue();
        });
        await press("#links-retry");
        await expect(page.locator("#links-retry"), `${label}: retrying disables the button`).toBeDisabled();
        await expect(band.locator(".animate-spin"), `${label}: retrying spins`).toHaveCount(1);
        await expect(band, `${label}: retrying keeps the same band (no new alert is announced)`).toHaveAttribute("data-same-element", "yes");
        const retrying = listRequests;
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        expect(listRequests, `${label}: no second fetch while retrying`).toBe(retrying);
        release();
        await expect(section.locator("[data-link-row]").first(), `${label}: the retry shows the list`).toBeVisible();
        await expect(band, `${label}: the band goes once the list is read`).toHaveCount(0);
        await listFetchesSettled("retry");
        // after the list was read, a failed re-fetch keeps the list and shows no band
        await scenario("load-fail");
        const afterRead = listRequests;
        await expect
          .poll(
            async () => {
              await page.evaluate(() => window.dispatchEvent(new Event("focus")));
              return listRequests;
            },
            { message: `${label}: focus re-fetches the list` },
          )
          .toBeGreaterThan(afterRead);
        await listFetchesSettled("failed re-fetch");
        await expect(section.locator("[data-link-row]").first(), `${label}: a failed re-fetch keeps the list`).toBeVisible();
        await expect(band, `${label}: a failed re-fetch shows no band`).toHaveCount(0);

        // the suspended band's supplement
        await scenario("susp");
        await page.goto("/accounts/acc_01", { waitUntil: "networkidle" });
        await expect(page.getByTestId("links-suspended")).toBeVisible();
        await expectToggles("suspended", "連携先からの投稿・反応は止まっています");

        // an organization Profile shows the organization name in b1 (the org line) and b3 (next to the linked date); a personal one shows neither
        for (const name of ["org-admin", "org-member"]) {
          await scenario(name);
          await page.goto("/accounts/acc_01", { waitUntil: "networkidle" });
          await expect(page.getByTestId("links-org-role"), `${label}: ${name} b1 shows the organization name`).toContainText("ShuttlePub Team");
          await press("#link-open-link_03");
          await expect(page.getByTestId("link-detail-org-name"), `${label}: ${name} b3 shows the organization name`).toContainText("ShuttlePub Team");
        }
        await scenario("multi");
        await page.goto("/accounts/acc_01", { waitUntil: "networkidle" });
        await expect(page.getByTestId("links-org-role"), `${label}: a personal Profile shows no organization line`).toHaveCount(0);
        await press("#link-open-link_03");
        await expect(page.getByTestId("link-detail"), `${label}: personal b3 opens`).toBeVisible();
        await expect(page.getByTestId("link-detail-org-name"), `${label}: a personal b3 shows no organization name`).toHaveCount(0);

        await scenario("default");
        expect(errors, `${label}: browser errors`).toEqual([]);
        console.info(`OK link management at ${viewport.name}: external links, in-page screens and focus, modal keyboard, supplements by ${touch ? "tap" : "click"} with aria, re-fetch on focus / visible`);
      } finally {
        await context.close();
      }
    }
    expect(await server.networkViolations()).toEqual([]);
  } finally {
    await server.stop();
    core.stop();
  }
}

export async function verifyEmumet(frontendRoot: string) {
  if (!isAbsolute(frontendRoot)) throw new Error("FRONTEND_ROOT must be an absolute path");
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({
      ...(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {}),
    });
    await verifyHydration(browser, frontendRoot);
    await verifyDialogs(browser, frontendRoot);
    await verifyConsentReturn(browser, frontendRoot);
    await verifyLinks(browser, frontendRoot);
    console.info("Emumet username hydration and dialog checks passed");
  } finally {
    await browser?.close();
  }
}

if (import.meta.main) {
  await verifyEmumet(resolve(process.env.FRONTEND_ROOT ?? resolve(import.meta.dir, "../../../..")));
}
