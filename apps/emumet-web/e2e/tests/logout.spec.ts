import { expect, test } from "../support/audit.ts";
import {
  BFF,
  HYDRA_PUBLIC,
  activeKratosSessions,
  createIdentity,
  deleteKratosSessions,
  kratosWhoami,
  rand,
  record,
} from "../support/stack.ts";
import { createProfile, kratosLogin, kratosSessionValue, newUser, spaLogin } from "../support/world.ts";
import { permitReset } from "../support/permit-reset.ts";

// RE-04 (U8, the ordinary logout): POST /auth/logout ends the Kratos session as well, not only the BFF's session cookie.
// Real BFF and Kratos v1.3.1; every scenario has its own browser context. The Kratos part is the same function the switch uses.

const ORIGIN = { Origin: BFF };

test.describe("通常のログアウトで Kratos も失効する", () => {
  test("LO-1 POST /auth/logout: 200 {loggedOut:true}。Kratos の session も失効し、控えた cookie だけでも whoami は 401、admin の active は 0 件", async ({ page }) => {
    // A is an identity of this test only.
    const a = await newUser(page, "lo1");
    const cookie = await kratosSessionValue(page.context());
    expect(cookie).toBeTruthy();
    // Before: the saved cookie alone proves a live session of A, and Kratos counts exactly one.
    expect(await kratosWhoami(cookie)).toEqual({ status: 200, identityId: a.identityId });
    expect(await activeKratosSessions(a.identityId)).toBe(1);
    expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(200);

    const response = await page.request.post(`${BFF}/auth/logout`, { headers: ORIGIN });
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ loggedOut: true });
    const deleted = response
      .headersArray()
      .filter((header) => header.name.toLowerCase() === "set-cookie")
      .map((header) => header.value)
      .filter((value) => /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(value))
      .map((value) => value.split("=")[0]);
    expect(deleted).toEqual(expect.arrayContaining(["ory_kratos_session", "ratcap_session", "ratcap_auth_gen", "ratcap_oauth"]));

    expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(401);
    expect((await kratosWhoami(await kratosSessionValue(page.context()))).status).toBe(401);
    expect(await kratosSessionValue(page.context())).toBeNull();
    expect(await kratosWhoami(cookie), "Kratos itself no longer accepts the saved cookie").toEqual({ status: 401, identityId: null });
    expect(await activeKratosSessions(a.identityId)).toBe(0);
    record("logout:LO-1", { whoamiAfterLogout: 401, activeSessionsAfterLogout: 0 });
  });

  test("LO-2 ログアウトの後に別のアカウントでログイン: SPA の認可は prompt=login をちょうど 1 つ付け、session と whoami は B (A ではない)", async ({ page, browser }) => {
    const a = await newUser(page, "lo2a");
    const otherContext = await browser.newContext({ locale: "ja-JP" });
    let b: Awaited<ReturnType<typeof newUser>>;
    try {
      b = await newUser(await otherContext.newPage(), "lo2b");
    } finally {
      await otherContext.close();
    }
    expect((await page.request.post(`${BFF}/auth/logout`, { headers: ORIGIN })).status()).toBe(200);
    expect(await activeKratosSessions(a.identityId)).toBe(0);

    const prompts: string[][] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.url().startsWith(`${HYDRA_PUBLIC}/oauth2/auth`) && url.searchParams.get("client_id") === "ratcap-bff") prompts.push(url.searchParams.getAll("prompt"));
    });
    permitReset(b.email);
    await kratosLogin(page, b.email);
    await spaLogin(page);
    expect(prompts.length).toBeGreaterThanOrEqual(1);
    for (const value of prompts) expect(value).toEqual(["login"]);
    const session = (await (await page.request.get(`${BFF}/auth/session`)).json()) as { username: string };
    expect(session.username).toBe(b.email);
    expect((await kratosWhoami(await kratosSessionValue(page.context()))).identityId).toBe(b.identityId);
    record("logout:LO-2", { promptOfTheSpaAuthorization: prompts[0], sessionIsB: true });
  });

  test("LO-3 Kratos のログインがすでにないときのログアウト: 200 {loggedOut:true}。BFF の session・世代・PendingOAuth の削除はされる", async ({ page }) => {
    const email = `lo3-${rand()}@u3-e2e.example`;
    const identityId = await createIdentity(email);
    await kratosLogin(page, email);
    await spaLogin(page);
    await createProfile(page, "lo3");
    // Kratos forgets the login before the BFF's logout runs (the flow answers 401).
    await deleteKratosSessions(identityId);
    expect(await activeKratosSessions(identityId)).toBe(0);

    const response = await page.request.post(`${BFF}/auth/logout`, { headers: ORIGIN });
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ loggedOut: true });
    const deleted = response
      .headersArray()
      .filter((header) => header.name.toLowerCase() === "set-cookie")
      .map((header) => header.value)
      .filter((value) => /Max-Age=0/i.test(value))
      .map((value) => value.split("=")[0]);
    expect(deleted).toEqual(expect.arrayContaining(["ratcap_session", "ratcap_auth_gen", "ratcap_oauth"]));
    expect((await page.request.get(`${BFF}/auth/session`)).status()).toBe(401);
  });
});
