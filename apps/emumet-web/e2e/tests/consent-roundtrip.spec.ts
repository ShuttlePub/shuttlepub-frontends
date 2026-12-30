import { expect, test } from "../support/audit.ts";
import {
  attemptStates,
  auditCount,
  authorizeUrl,
  linkCount,
  newLinkClient,
  record,
  type LinkClient,
} from "../support/stack.ts";
import { T, choose, chooseAndAllow, finish, linkOf, listLinks, newUser, openConsent, ownerToken } from "../support/world.ts";

// RE-01: the normal consent through the real BFF, Emumet, Hydra v2.3.0 and Kratos.
test.describe("通常の同意 (実経路)", () => {
  test("new → skip (再同意): 実際の GET から BFF が作った POST で成功し、client がトークンの対を得る", async ({ page }) => {
    const user = await newUser(page);
    const client = await newLinkClient();
    try {
      // new: the confirmation step is shown and the client receives an access/refresh pair.
      await openConsent(page, client);
      expect(await chooseAndAllow(page, user.username)).toBe("confirm");
      const first = await finish(page, client, "new");
      expect(first.refresh, "refresh token is issued").toBeTruthy();
      expect(first.claims.ext.link_id).toBeTruthy();
      expect(first.claims.ext.grant_id).toBeTruthy();

      const token = await ownerToken(page);
      const links = await listLinks(token, user.profileNanoid);
      const link = linkOf(links, client);
      expect(link?.status).toBe("active");
      expect(link?.permissions).toMatchObject({ sign: true, receive: true, collection: true });
      expect(links.collection?.link_id).toBe(link?.id);
      expect(first.claims.ext.link_id).toBe(link?.id);
      expect(auditCount(client.id)).toBe(1);
      expect(attemptStates(client.id)).toEqual(["verified"]);

      // skip: the same client again; the three required permissions are all there, so no confirmation step.
      await openConsent(page, client);
      expect(await chooseAndAllow(page, user.username)).toBe("skip");
      const second = await finish(page, client, "skip");
      expect(second.claims.ext.link_id).toBe(first.claims.ext.link_id);
      expect(second.claims.ext.grant_id, "the grant is replaced by the re-consent").not.toBe(first.claims.ext.grant_id);
      expect(linkCount(client.id)).toBe(1);
      expect(auditCount(client.id)).toBe(2);
      expect(attemptStates(client.id)).toEqual(["verified", "verified"]);
      // The skip sends include_private=false (Emumet requires the bool) but keeps what was stored: the setting is unchanged.
      const afterSkip = linkOf(await listLinks(token, user.profileNanoid), client);
      expect(afterSkip?.id).toBe(link?.id);
      expect(afterSkip?.permissions.receive_private, "the skip keeps the stored private setting").toBe(link?.permissions.receive_private);
    } finally {
      client.close();
    }
  });

  test("拒否すると client へ自動で戻る (error=consent_denied: Emumet の従来の拒否)。link は作られない (V0-B B5)", async ({ page }) => {
    const user = await newUser(page);
    const client = await newLinkClient();
    try {
      await openConsent(page, client);
      await page.locator("button.xbtn:visible").click();
      await expect(page.locator("h1.title")).toHaveText(T.denyTitle);
      const query = await client.nextCallback();
      expect(query.get("error")).toBe("consent_denied");
      expect(query.get("code")).toBeNull();
      expect(linkCount(client.id)).toBe(0);
      const links = await listLinks(await ownerToken(page), user.profileNanoid);
      expect(linkOf(links, client)).toBeUndefined();
      record("deny", { callbackError: query.get("error") });
    } finally {
      client.close();
    }
  });

  test("スイッチの本体 (中央) を押してオフにして許可すると、保存される receive_private は false (D104・E-3)", async ({ page }) => {
    const user = await newUser(page);
    const client = await newLinkClient();
    try {
      await openConsent(page, client);
      await choose(page, user.username);
      await page.locator("#lc-next").click();
      const confirm = page.locator('section[data-step^="s3-"]:not([hidden])');
      const toggle = confirm.locator('input[name^="ip:"]');
      await expect(toggle, "new starts with the private toggle on").toBeChecked();
      const box = await confirm.locator(".sw").boundingBox();
      expect(box, "the switch is rendered").not.toBeNull();
      await page.mouse.click((box?.x ?? 0) + (box?.width ?? 0) / 2, (box?.y ?? 0) + (box?.height ?? 0) / 2);
      await expect(toggle, "a click on the middle of the switch flips it").not.toBeChecked();
      await confirm.locator('button[name="decision"][value="allow"]').click();
      await finish(page, client, "new");
      const link = linkOf(await listLinks(await ownerToken(page), user.profileNanoid), client);
      expect(link?.status).toBe("active");
      expect(link?.permissions.receive_private, "the switched-off value is the stored one").toBe(false);
      record("switchBodyOff", { receivePrivate: link?.permissions.receive_private });
    } finally {
      client.close();
    }
  });
});

// RE-05 (E9): a request that does not meet the issuing conditions is rejected at Hydra by Emumet and the
// BFF follows the redirect_to Emumet returned: the client gets an OAuth error instead of a failure screen.
test.describe("E9: 発行条件を満たさない要求は接続元へ OAuth エラーで戻る", () => {
  const variants: ReadonlyArray<{ name: string; scope: string; audience: string | null; error: string }> = [
    { name: "offline_access を要求していない", scope: "openid emumet:sign emumet:receive.inbox emumet:forward.outbox", audience: "https://emumet.e2e.example/internal/emumet/sign", error: "invalid_scope" },
    { name: "署名用 audience を要求していない", scope: "openid offline_access emumet:sign emumet:receive.inbox emumet:forward.outbox", audience: null, error: "invalid_request" },
  ];
  for (const variant of variants) {
    test(variant.name, async ({ page }) => {
      const user = await newUser(page);
      const client: LinkClient = await newLinkClient();
      try {
        await page.goto(authorizeUrl(client, { scope: variant.scope, audience: variant.audience }));
        const query = await client.nextCallback();
        expect(query.get("error")).toBe(variant.error);
        expect(query.get("code")).toBeNull();
        // Nothing was committed: no link, no audit, no attempt.
        expect(linkCount(client.id)).toBe(0);
        expect(auditCount(client.id)).toBe(0);
        expect(attemptStates(client.id)).toEqual([]);
        const links = await listLinks(await ownerToken(page), user.profileNanoid);
        expect(linkOf(links, client)).toBeUndefined();
        record(`e9:${variant.error}`, { callbackError: query.get("error"), description: query.get("error_description") });
      } finally {
        client.close();
      }
    });
  }
});
