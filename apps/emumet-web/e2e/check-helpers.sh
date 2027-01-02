#!/usr/bin/env bash
# Static checks of the E2E helpers (run by CI and by e2e/run.sh; no docker):
#   1. every spec takes `test` from support/audit.ts (so its browser requests are audited) and skips nothing;
#   2. the only write to Emumet's auth mail tables is the one delete of support/permit-reset.ts (docs/auth-mail.md);
#   3. permitReset is called only by the tests listed below (never by the tests of the limits);
#   4. the only write to the registration sources is the one delete of support/source-reset.ts, used by its one test.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
failed=0
fail() {
  echo "check-helpers: $1" >&2
  failed=1
}

while IFS= read -r spec; do
  grep -Eq '^import \{[^}]*\btest\b[^}]*\} from "(\.\./)+support/audit\.ts";$' "$spec" || fail "$spec: \`test\` must come from support/audit.ts"
  if grep -Eq '^import \{[^}]*\btest\b[^}]*\} from "@playwright/test";$' "$spec"; then fail "$spec: \`test\` imported from @playwright/test"; fi
  if grep -Eq '\btest(\.describe)?\.(skip|fixme|only)\b' "$spec"; then fail "$spec: skip, fixme and only are not used"; fi
done < <(find tests -name '*.spec.ts' | sort)

writes="$(grep -rEi '(delete from|insert into|update) +auth_mail_' --include='*.ts' . || true)"
expected_write='./support/permit-reset.ts:const DELETE = `DELETE FROM auth_mail_permits p WHERE p.recipient_hash = encode(sha256(convert_to('\''emumet/auth-mail/recipient:'\'' || :'\''email'\'', '\''UTF8'\'')), '\''hex'\'') AND p.consumed_at IS NOT NULL'
[[ "$writes" == "$expected_write" ]] || fail "the writes to auth_mail_* differ from the one delete: $writes"
grep -qF 'AND EXISTS (SELECT 1 FROM auth_mail_outbox o WHERE o.permit_id = p.permit_id);`;' support/permit-reset.ts || fail "the delete no longer keeps unconsumed permits and the outbox"

source_writes="$(grep -rEi '(delete from|insert into|update) +auth_registration_' --include='*.ts' . || true)"
expected_source_write='./support/source-reset.ts:  psql(`DELETE FROM auth_registration_sources WHERE source_hash = ${OWN};`);'
[[ "$source_writes" == "$expected_source_write" ]] || fail "the writes to auth_registration_* differ from the one delete: $source_writes"
source_users="$(grep -rl 'sourceReset' tests | LC_ALL=C sort)"
[[ "$source_users" == tests/auth-registration.spec.ts ]] || fail "sourceReset is for the test of the source limit only: $source_users"

# <spec file>|<first word of the test title>
allowed='auth-code-login.spec.ts|AE-RL
auth-code-login.spec.ts|C51-N
auth-recovery.spec.ts|A2a-2FA
auth-recovery.spec.ts|AU-9
auth-registration.spec.ts|RD-1
conflict-failure.spec.ts|(a'\'')
logout.spec.ts|LO-2
same-tab-and-accounts.spec.ts|別の
same-tab-and-accounts.spec.ts|同意
switch-account.spec.ts|SW-1
switch-account.spec.ts|SW-2
switch-account.spec.ts|SW-F3a-1
switch-account.spec.ts|SW-F3a-2
switch-account.spec.ts|SW-F3b
switch-account.spec.ts|SW-F3c
switch-account.spec.ts|SW-F4
switch-account.spec.ts|SW-N1
switch-account.spec.ts|SW-N2
switch-account.spec.ts|SW-R1
switch-account.spec.ts|SW-R2'
callers="$(
  cd tests
  for spec in *.spec.ts; do
    awk -v file="$spec" '
      /^[[:space:]]*test\(/ { title = $0; sub(/^[[:space:]]*test\(["`]/, "", title); sub(/[ "`].*$/, "", title) }
      /^[[:space:]]*permitReset\(/ { print file "|" title }
    ' "$spec"
  done | LC_ALL=C sort -u
)"
difference="$(diff <(printf '%s\n' "$allowed" | LC_ALL=C sort) <(printf '%s\n' "$callers") || true)"
[[ -z "$difference" ]] || fail "permitReset callers differ from the list: $difference"

exit "$failed"
