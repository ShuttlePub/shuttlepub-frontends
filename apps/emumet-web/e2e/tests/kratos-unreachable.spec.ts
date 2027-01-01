import { expect, test } from "../support/audit.ts";
import { BFF, insideKratos, startHydra, stopHydra } from "../support/stack.ts";
import { expectUnreachable, roundTrip } from "../support/roundtrip.ts";

// FB-1: Kratos' public API is reachable only inside the shared namespace (the BFF), and the login still makes the round trip
// through Hydra and Emumet. Run in the first phase and again after Hydra was recreated for the expiry phase.

test.describe("Kratos public は BFF からだけ (FB-1)", () => {
  test("(a) ブラウザから Kratos public の 4 宛先に届かない。(b) namespace の中の whoami は 401 で届く", async ({ page, audit }) => {
    await expectUnreachable(page, audit.expectBlocked);
    expect(insideKratos("whoami", null)).toEqual({ status: 401, identityId: null });
  });

  test("(d)(e) 実画面のコードのログイン → SPA の往復 → 試験の client の認可と交換。cookie の範囲", async ({ page }) => {
    await roundTrip(page, { whoami: true });
  });

  test("(f) Hydra の停止中も BFF と namespace は生きていて、再起動の後に (a)(e) が通る", async ({ page, audit }) => {
    stopHydra();
    try {
      expect((await page.request.get(`${BFF}/`)).status()).toBe(200);
      expect(insideKratos("whoami", null)).toEqual({ status: 401, identityId: null });
    } finally {
      await startHydra();
    }
    await expectUnreachable(page, audit.expectBlocked);
    await roundTrip(page, { whoami: true });
  });
});
