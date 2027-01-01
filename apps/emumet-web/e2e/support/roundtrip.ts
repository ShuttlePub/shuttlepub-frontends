// FB-1: what the browser cannot reach, and the login round trip through the BFF, Hydra and Emumet (kratos-unreachable.spec.ts
// and the TOTP runner's smoke).
import type { Page } from "@playwright/test";
import { expect } from "./audit.ts";
import { BFF, EMUMET_BROWSER, HYDRA_PUBLIC, authorizeUrl, createIdentity, exchange, kratosWhoami, netnsAddresses, newApiClient, rand } from "./stack.ts";
import { kratosSessionValue, loginWithForm } from "./world.ts";

/** Every address the browser could try for Kratos' public API. */
export function kratosAddresses(): string[] {
  return ["localhost", "127.0.0.1", ...netnsAddresses(), "kratos"].map((host) => `http://${host}:14433/sessions/whoami`);
}

export async function expectUnreachable(page: Page, expectBlocked: (url: string) => void): Promise<void> {
  for (const address of kratosAddresses()) {
    expectBlocked(address);
    await expect(page.goto(address, { timeout: 10_000 }), address).rejects.toThrow();
  }
}

/** A new identity logs in on the real screen, gets the SPA's session, then a test client gets its own token for the same identity. */
export async function roundTrip(page: Page, options: { whoami: boolean }): Promise<void> {
  const email = `t2-${rand()}@u3-e2e.example`;
  const identityId = await createIdentity(email);
  const sent: { url: URL; cookies: string[] }[] = [];
  page.on("request", async (request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/auth/callback" && url.pathname !== "/oauth2/login" && url.pathname !== "/callback") return;
    const cookie = (await request.allHeaders())["cookie"] ?? "";
    sent.push({ url, cookies: cookie.split("; ").map((pair) => pair.split("=")[0] as string).filter(Boolean) });
  });

  await page.goto(`${BFF}/login`);
  await loginWithForm(page, email);
  await page.waitForURL(`${BFF}/`);
  const session = await page.request.get(`${BFF}/auth/session`);
  expect(session.status()).toBe(200);
  expect(((await session.json()) as { username: string }).username).toBe(email);
  // Needs docker (the TOTP runner has none: there the token's subject below shows the identity).
  if (options.whoami) expect(await kratosWhoami(await kratosSessionValue(page.context()))).toEqual({ status: 200, identityId });

  const client = await newApiClient();
  try {
    await page.goto(authorizeUrl(client, { scope: "openid", audience: "account" }));
    const code = (await client.nextCallback()).get("code");
    expect(code).toBeTruthy();
    expect((await exchange(client, code as string)).claims.sub).toBe(identityId);
  } finally {
    client.close();
  }

  // What each hop carried (cookies are per host, not per port).
  const of = (origin: string, pathname: string) => sent.filter((item) => item.url.origin === origin && item.url.pathname === pathname);
  const bffCallbacks = of(BFF, "/auth/callback");
  expect(bffCallbacks.length).toBeGreaterThanOrEqual(1);
  for (const item of bffCallbacks) expect(item.cookies).toEqual(expect.arrayContaining(["ratcap_oauth", "ratcap_auth_gen"]));
  const logins = of(EMUMET_BROWSER, "/oauth2/login");
  expect(logins.length).toBeGreaterThanOrEqual(1);
  for (const item of logins) expect(item.cookies).toContain("ory_kratos_session");
  const clientCallbacks = sent.filter((item) => item.url.pathname === "/callback");
  expect(clientCallbacks.length).toBeGreaterThanOrEqual(1);
  for (const item of clientCallbacks) expect(item.cookies.filter((name) => name.startsWith("ory_kratos") || name.startsWith("ratcap_"))).toEqual([]);

  const cookies = await page.context().cookies();
  const domains = (prefix: string): string[] => [...new Set(cookies.filter((cookie) => cookie.name.startsWith(prefix)).map((cookie) => cookie.domain))];
  expect(domains("ory_kratos_session")).toEqual(["localhost"]);
  expect(domains("ratcap_")).toEqual(["localhost"]);
  expect(domains("ory_hydra")).toEqual([new URL(HYDRA_PUBLIC).hostname]);
}
