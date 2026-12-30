import { expect, type BrowserContext, type Page } from "@playwright/test";
import { LINK_CONSENT_TEXT } from "../../../../packages/auth-core/src/link-consent-text.ts";
import {
  BFF,
  EMUMET,
  authorizeUrl,
  createIdentity,
  exchange,
  newApiClient,
  rand,
  type AuthorizeOptions,
  type LinkClient,
  type Tokens,
} from "./stack.ts";
import { mailbox } from "./mail.ts";

/** The Japanese screen text (the context's locale is ja-JP). The same table the BFF renders from. */
export const T = LINK_CONSENT_TEXT.ja;

export type User = {
  readonly email: string;
  /** The Kratos identity id. */
  readonly identityId: string;
  readonly profileNanoid: string;
  readonly username: string;
};

const ORIGIN_HEADERS = { Origin: BFF };

export async function kratosLogin(page: Page, email: string): Promise<void> {
  const box = await mailbox(email);
  const sent = await page.request.post(`${BFF}/auth/login/code`, { headers: ORIGIN_HEADERS, data: { email } });
  expect(sent.status(), "send of the login code through the BFF").toBe(200);
  expect(((await sent.json()) as { state: string }).state).toBe("sent");
  const code = await box.next("login");
  const response = await page.request.post(`${BFF}/auth/login/code/verify`, { headers: ORIGIN_HEADERS, data: { email, code } });
  expect(response.status(), "Kratos login through the BFF").toBe(200);
  expect(((await response.json()) as { next: string }).next).toBe("authorize");
}

/** The Kratos session cookie of a browser context (null: none). */
export async function kratosSessionValue(context: BrowserContext): Promise<string | null> {
  const cookie = (await context.cookies()).find((item) => item.name === "ory_kratos_session");
  return cookie?.value ?? null;
}

/** Sends the code from the SPA's login screen (the page is on /login) and returns the code of the mail. */
export async function sendCodeWithForm(page: Page, email: string): Promise<string> {
  const box = await mailbox(email);
  await page.locator("#login-email").fill(email);
  await page.getByRole("button", { name: "コードを送る", exact: true }).click();
  await expect(page.locator("#login-code")).toBeVisible();
  return box.next("login");
}

/** Fills in and submits the SPA's login form (the page is on /login): the email, then the code of the mail. */
export async function loginWithForm(page: Page, email: string): Promise<void> {
  const code = await sendCodeWithForm(page, email);
  await page.locator("#login-code").fill(code);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
}

/** The emumet-web (SPA) session: Hydra authorization code flow of the BFF's own client. */
export async function spaLogin(page: Page): Promise<void> {
  await page.goto(`${BFF}/auth/oauth/start?return_to=/`);
  await page.waitForURL(`${BFF}/`);
  expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(200);
}

export async function graphql(page: Page, query: string, variables: Record<string, unknown> = {}): Promise<any> {
  const response = await page.request.post(`${BFF}/graphql`, { headers: ORIGIN_HEADERS, data: { query, variables } });
  const body = await response.json();
  expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
  return body.data;
}

export async function createProfile(page: Page, label: string): Promise<{ profileNanoid: string; username: string }> {
  const username = `u3${label}${rand()}`.toLowerCase().slice(0, 24);
  const data = await graphql(
    page,
    "mutation($input: CreateAccountInput!) { createAccount(input: $input) { id profileId profileUsername } }",
    { input: { name: `U3 ${username}`, username } },
  );
  expect(data.createAccount.profileUsername).toBe(username);
  return { profileNanoid: data.createAccount.profileId, username };
}

/** A user with a Kratos session, an emumet-web session and one personal Profile. */
export async function newUser(page: Page, label = "user"): Promise<User> {
  const email = `${label}-${rand()}@u3-e2e.example`;
  const identityId = await createIdentity(email);
  await kratosLogin(page, email);
  await spaLogin(page);
  return { email, identityId, ...(await createProfile(page, label)) };
}

/** Another Profile of the signed-in user (a second Account). */
export async function addProfile(page: Page, label: string): Promise<{ profileNanoid: string; username: string }> {
  return createProfile(page, label);
}

/** The owner API token (audience `account`) of whoever is signed in to Kratos in this browser context. */
export async function ownerToken(page: Page): Promise<string> {
  const client = await newApiClient();
  try {
    await page.goto(authorizeUrl(client, { scope: "openid", audience: "account" }));
    const query = await client.nextCallback();
    const code = query.get("code");
    expect(code, `authorization code (callback query: ${query})`).toBeTruthy();
    const tokens: Tokens = await exchange(client, code as string);
    return tokens.access;
  } finally {
    client.close();
  }
}

export type OwnerLink = {
  readonly id: string;
  readonly client_id: string | null;
  readonly status: string;
  readonly permissions: { readonly sign: boolean; readonly receive: boolean; readonly receive_private: boolean; readonly collection: boolean };
};

export async function listLinks(token: string, profileNanoid: string): Promise<{ items: OwnerLink[]; collection: { link_id: string } | null }> {
  const response = await fetch(`${EMUMET}/api/v1/profiles/${profileNanoid}/links`, { headers: { Authorization: `Bearer ${token}` } });
  expect(response.status).toBe(200);
  return (await response.json()) as { items: OwnerLink[]; collection: { link_id: string } | null };
}

export async function unlink(token: string, profileNanoid: string, linkId: string): Promise<void> {
  const response = await fetch(`${EMUMET}/api/v1/profiles/${profileNanoid}/links/${linkId}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  expect(response.status).toBe(204);
}

export function linkOf(links: { items: OwnerLink[] }, client: LinkClient): OwnerLink | undefined {
  return links.items.find((item) => item.client_id === client.id);
}

// ---------------------------------------------------------------- the consent screen of the BFF

export function challengeOf(url: string): string {
  const challenge = new URL(url).searchParams.get("consent_challenge");
  expect(challenge, `consent_challenge in ${url}`).toBeTruthy();
  return challenge as string;
}

/** Starts an authorization request of `client` and waits for the Profile selection screen. Returns the challenge. */
export async function openConsent(page: Page, client: LinkClient, options: AuthorizeOptions = {}): Promise<string> {
  await page.goto(authorizeUrl(client, options));
  await expect(page.locator("#lc-form")).toBeVisible();
  return challengeOf(page.url());
}

export async function choose(page: Page, username: string): Promise<void> {
  const toChoose = page.locator('[data-step="s1"] [data-go="s2"]');
  if (await toChoose.isVisible()) await toChoose.click();
  await page.locator("label.pf", { hasText: username }).locator('input[type="radio"]').check();
}

/** Allows the chosen Profile: the confirmation step for `new`/`required`, the continue button for `skip`. */
export async function allow(page: Page): Promise<"confirm" | "skip"> {
  const skip = page.locator("#lc-continue");
  if (await skip.isVisible()) {
    await skip.click();
    return "skip";
  }
  await page.locator("#lc-next").click();
  await page.locator('section[data-step^="s3-"]:not([hidden]) button[name="decision"][value="allow"]').click();
  return "confirm";
}

export async function chooseAndAllow(page: Page, username: string): Promise<"confirm" | "skip"> {
  await choose(page, username);
  return allow(page);
}

export async function expectSuccess(page: Page, mode: "new" | "skip" = "new"): Promise<void> {
  await expect(page.locator("h1.title")).toHaveText(mode === "skip" ? T.okSkipTitle : T.okTitle);
}

/**
 * The success screen returns to the client by itself; the client's callback carries the authorization code.
 * `original` (the state and the PKCE verifier of the authorization request the client started) are checked when given:
 * the callback carries the same state, and the code is exchanged with the same verifier.
 */
export async function finish(page: Page, client: LinkClient, mode: "new" | "skip" = "new", original: { state?: string; verifier?: string } = {}): Promise<Tokens> {
  await expectSuccess(page, mode);
  const query = await client.nextCallback();
  expect(query.get("error"), `callback error (query: ${query})`).toBeNull();
  if (original.state !== undefined) expect(query.get("state"), "the client's own state, unchanged").toBe(original.state);
  const code = query.get("code");
  expect(code, `authorization code (callback query: ${query})`).toBeTruthy();
  return exchange(client, code as string, original.verifier);
}

/** A complete consent of `username` for `client` in a fresh tab of the same browser context. */
export async function consentInNewTab(context: BrowserContext, client: LinkClient, username: string, mode: "new" | "skip" = "new"): Promise<Tokens> {
  const tab = await context.newPage();
  try {
    await openConsent(tab, client);
    await chooseAndAllow(tab, username);
    return await finish(tab, client, mode);
  } finally {
    await tab.close();
  }
}

/** The part of the collection_moved banner that does not depend on the Profile name. */
export const MOVED_CORE = T.movedBanner.slice(T.movedBanner.indexOf("」") + 1).split("。")[0] ?? "";

export async function expectOutageBanner(page: Page): Promise<void> {
  await expect(page.getByRole("alert")).toContainText(T.outageBanner);
  await expect(page.locator("body")).not.toContainText(T.restartBody);
}

/** Presses the retry button of the outage band / the committed screen until the success screen appears (an accept lease may still be held). */
export async function retryUntilSuccess(page: Page, mode: "new" | "skip" = "new"): Promise<void> {
  await expect(async () => {
    await page.getByRole("button", { name: T.retry }).click();
    await expect(page.locator("h1.title")).toHaveText(mode === "skip" ? T.okSkipTitle : T.okTitle, { timeout: 5_000 });
  }).toPass({ timeout: 60_000, intervals: [1_000, 3_000, 5_000] });
}
