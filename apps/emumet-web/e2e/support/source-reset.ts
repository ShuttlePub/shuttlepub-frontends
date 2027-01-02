// A-G7: forgets the passes of this test run's own registration source (Emumet counts 20 per source and hour,
// docs/auth-assurance.md). The source is the one the BFF passed last, so a test calls this right after a send of its own.
// Only for the test of that limit and the tests around it (e2e/check-helpers.sh).
import { execFileSync } from "node:child_process";
import { PG_CONTAINER } from "./stack.ts";

const psql = (sql: string): string =>
  execFileSync("docker", ["exec", "-i", PG_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA"], { input: sql, encoding: "utf8" }).trim();

const OWN = "(SELECT source_hash FROM auth_registration_sources ORDER BY passed_at DESC LIMIT 1)";

/** The passes counted for the source of the latest pass. */
export function sourcePasses(): number {
  return Number(psql(`SELECT count(*) FROM auth_registration_sources WHERE source_hash = ${OWN};`));
}

/** The permits Emumet has issued for an address, counted by the recipient hash it keeps (docs/auth-mail.md). */
export function permitCount(email: string): number {
  if (!/^[a-z0-9][a-z0-9-]{0,62}@u3-e2e\.example$/.test(email)) throw new Error(`not a test address: ${email}`);
  return Number(psql(`SELECT count(*) FROM auth_mail_permits WHERE recipient_hash = encode(sha256(convert_to('emumet/auth-mail/recipient:' || '${email}', 'UTF8')), 'hex');`));
}

export function sourceReset(): void {
  psql(`DELETE FROM auth_registration_sources WHERE source_hash = ${OWN};`);
}
