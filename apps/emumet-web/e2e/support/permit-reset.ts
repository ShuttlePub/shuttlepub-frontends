// Q-R4: a test that has one address send a second code removes that address' consumed permits, so that the 60 second
// interval does not apply. The delete statement is Emumet's (docs/auth-mail.md "Retention and cleanup"). Only for the
// tests listed in e2e/check-helpers.sh; never for the tests of the limits (AE-6).
import { execFileSync } from "node:child_process";
import { test } from "@playwright/test";
import { receivedInThisTest } from "./mail.ts";
import { PG_CONTAINER } from "./stack.ts";

const DELETE = `DELETE FROM auth_mail_permits p WHERE p.recipient_hash = encode(sha256(convert_to('emumet/auth-mail/recipient:' || :'email', 'UTF8')), 'hex') AND p.consumed_at IS NOT NULL
  AND EXISTS (SELECT 1 FROM auth_mail_outbox o WHERE o.permit_id = p.permit_id);`;

export function permitReset(email: string): void {
  if (!/^[a-z0-9][a-z0-9-]{0,62}@u3-e2e\.example$/.test(email)) throw new Error(`not a test address: ${email}`);
  // Only right before the next send, after the mail of the previous one arrived.
  if (!receivedInThisTest(email)) throw new Error("permitReset before any mail of this address arrived in this test");
  const out = execFileSync("docker", ["exec", "-i", PG_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-v", `email=${email}`, "-tA"], { input: DELETE, encoding: "utf8" }).trim();
  test.info().annotations.push({ type: "permit-reset", description: out });
}
