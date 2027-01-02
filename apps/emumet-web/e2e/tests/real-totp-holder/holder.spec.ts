import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "../../support/audit.ts";
import { holderFile, prepareTotpHolder } from "../../support/totp-holder.ts";

// Runs on the host before the real-totp tests: it needs docker, which the TOTP runner does not have.
test("AU-3 の準備: passkey と認証アプリを持つ人を作る", async ({ page }) => {
  const holder = await prepareTotpHolder(page);
  mkdirSync(dirname(holderFile), { recursive: true });
  writeFileSync(holderFile, JSON.stringify(holder));
});
