import { test } from "../../support/audit.ts";
import { expectUnreachable, roundTrip } from "../../support/roundtrip.ts";

// The TOTP runner (run.sh --phase totp): from its isolated network the browser still cannot reach Kratos' public API, and the
// forwarder gives the same URLs as on the host, so the login round trip works (FB-6).
test("TOTP の runner: Kratos public に届かず (FB-1 (a))、ログインの往復が通る", async ({ page, audit }) => {
  await expectUnreachable(page, audit.expectBlocked);
  await roundTrip(page, { whoami: false });
});
