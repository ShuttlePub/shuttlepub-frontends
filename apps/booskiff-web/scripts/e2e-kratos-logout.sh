#!/usr/bin/env bash
# Logout regression against a real Kratos v1.3.1 (L-7): the real booskiff-web BFF must end the Kratos session.
# Needs only docker (compose plugin) and bun: no Booskiff core checkout and no token, so CI runs it on every pull request.
#
#   bash scripts/e2e-kratos-logout.sh        (from apps/booskiff-web, after `bun install --frozen-lockfile` at the repository root)
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KRATOS_LOGOUT_E2E_SECRET="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
export KRATOS_LOGOUT_E2E_SECRET
COMPOSE=(docker compose -f "$APP_DIR/e2e/kratos-logout/compose.yml" --project-name booskiff-web-kratos-logout)

# The Kratos container runs as an unprivileged user and must be able to read the bind-mounted config.
chmod 644 "$APP_DIR/e2e/kratos-logout/kratos.yml" "$APP_DIR/e2e/real/identity.schema.json"

# Fail rather than stopping another stack or talking to another Kratos.
for port in 24433 24434; do
  if (echo >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "Port $port is occupied; stop the conflicting process first." >&2
    exit 1
  fi
done

cleanup() {
  result=$?
  if [[ $result -ne 0 ]]; then
    "${COMPOSE[@]}" logs --no-color --tail 100 || true
  fi
  "${COMPOSE[@]}" down -v --remove-orphans
  exit "$result"
}
trap cleanup EXIT
"${COMPOSE[@]}" up --wait --wait-timeout 120
cd "$APP_DIR"
KRATOS_PUBLIC_URL=http://127.0.0.1:24433 KRATOS_ADMIN_URL=http://127.0.0.1:24434 bun test e2e/kratos-logout/ "$@"
