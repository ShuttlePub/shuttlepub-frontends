#!/usr/bin/env bash
# Real E2E of the Emumet link consent (U3): the real BFF (apps/emumet-web), the Emumet server, Hydra v2.3.0 and Kratos.
#
#   EMUMET_CORE_DIR=<checkout of ShuttlePub/Emumet at e2e/emumet-revision> bash e2e/run.sh      (from apps/emumet-web)
#
# Tools that must be on PATH (checked below, before anything is started):
#   docker (with the compose plugin), bun, curl, git,
#   purs 0.15.15 and esbuild (spago bundle runs both; the bundles are built by this script).
# Either enter the repository's Nix dev shell (`nix develop`, or direnv with the repository's .envrc), which provides purs, spago and esbuild,
# or set them up as CI does: purs 0.15.15 (purescript-contrib/setup-purescript) and esbuild (the copy under apps/ui-catalog/node_modules/.bin
# after `bun install --frozen-lockfile --ignore-scripts`, appended to the END of PATH so that its purs shim never hides the real purs).
# Also needed once: `bun install --frozen-lockfile` at the repository root, then `bunx playwright install chromium` in apps/emumet-web.
#
# Reused as it is: Emumet's own e2e/post-relay/compose.yml (PostgreSQL, Kratos, Hydra, Keto) and Emumet's own Dockerfile.
# New: e2e/compose.override.yml (Hydra's consent URL points at the BFF under test), the fault-injecting proxy
# (e2e/fault-proxy.ts) and the Playwright tests. Every secret below is a throw-away value generated for this run only.
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"
export EMUMET_CORE_DIR="${EMUMET_CORE_DIR:?Set EMUMET_CORE_DIR to the pinned Emumet checkout}"
EXPECTED_REV="$(<"$APP_DIR/e2e/emumet-revision")"
[[ "$EXPECTED_REV" =~ ^[0-9a-f]{40}$ ]]
ACTUAL_REV="$(git -C "$EMUMET_CORE_DIR" rev-parse HEAD)"
if [[ "$ACTUAL_REV" != "$EXPECTED_REV" ]]; then
  echo "Emumet revision differs from e2e/emumet-revision" >&2
  exit 1
fi
git -C "$EMUMET_CORE_DIR" diff --quiet HEAD -- Cargo.toml Cargo.lock kernel application driver server migrations

export E2E_COMPOSE_PROJECT="${E2E_COMPOSE_PROJECT:-emumet-link-consent-e2e}"
export E2E_BFF_ORIGIN="http://127.0.0.1:3000"
IMAGE="${EMUMET_E2E_IMAGE:-shuttlepub-emumet-link-e2e:${EXPECTED_REV:0:12}}"
SECRETS_VOLUME="${E2E_COMPOSE_PROJECT}-secrets"
EMUMET_CONTAINER="${E2E_COMPOSE_PROJECT}-emumet"
COMPOSE=(docker compose -p "$E2E_COMPOSE_PROJECT" -f "$EMUMET_CORE_DIR/e2e/post-relay/compose.yml" -f "$APP_DIR/e2e/compose.override.yml")
LOG_DIR="$APP_DIR/e2e/test-results"
REPORT_DIR="$APP_DIR/e2e/playwright-report"
PIDS=()

missing=()
for tool in docker bun curl git purs esbuild; do
  command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if ((${#missing[@]} > 0)); then
  echo "Missing on PATH: ${missing[*]} (see the header of this script: purs 0.15.15 and esbuild are needed for the bundles)" >&2
  exit 1
fi
docker compose version >/dev/null 2>&1 || { echo "docker compose (the compose plugin) is required" >&2; exit 1; }

for port in 3000 14433 14434 14444 14445 14446 14466 14467 15450 18080 18081 18090; do
  if (echo >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "Port $port is occupied; refusing to touch another stack." >&2
    exit 1
  fi
done

cleanup() {
  result=$?
  mkdir -p "$LOG_DIR"
  docker logs "$EMUMET_CONTAINER" >"$LOG_DIR/emumet.log" 2>&1 || true
  "${COMPOSE[@]}" logs --no-color >"$LOG_DIR/stack.log" 2>&1 || true
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  docker rm -f "$EMUMET_CONTAINER" >/dev/null 2>&1 || true
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker volume rm -f "$SECRETS_VOLUME" >/dev/null 2>&1 || true
  exit "$result"
}
trap cleanup EXIT
rm -rf "$LOG_DIR" "$REPORT_DIR"
mkdir -p "$LOG_DIR"

wait_http() {
  local url="$1" tries="${2:-120}"
  for ((i = 0; i < tries; i++)); do
    code="$(curl --silent --output /dev/null --write-out '%{http_code}' "$url" || true)"
    if [[ "$code" != "000" ]]; then return 0; fi
    sleep 1
  done
  echo "$url did not answer" >&2
  return 1
}

# 1. Emumet image (Emumet's own Dockerfile) and the Ory stack (Emumet's own compose, Hydra's consent URL overridden).
docker build --build-arg "EMUMET_REVISION=$EXPECTED_REV" -t "$IMAGE" "$EMUMET_CORE_DIR"
chmod 644 "$EMUMET_CORE_DIR/e2e/post-relay/hydra.yml" "$EMUMET_CORE_DIR/e2e/post-relay/kratos.yml"
E2E_CONSENT_TTL=5m "${COMPOSE[@]}" up -d --wait --wait-timeout 180

# 2. Emumet: the master key password exists only for this run, in a volume owned by the image's UID (as Emumet's own e2e does).
MASTER_PASSWORD="e2e-only-$(bun -e 'console.log(crypto.randomUUID())')"
printf '%s' "$MASTER_PASSWORD" | docker run --rm -i -v "$SECRETS_VOLUME:/s" --user 0 docker.io/library/debian:bookworm-slim \
  sh -c 'cat > /s/master-key-password && chown 10001:10001 /s/master-key-password && chmod 600 /s/master-key-password'
bun e2e/fault-proxy.ts >"$LOG_DIR/fault-proxy.log" 2>&1 &
PIDS+=($!)
docker run -d --name "$EMUMET_CONTAINER" --network host --user 10001:10001 --read-only --cap-drop ALL \
  -v "$SECRETS_VOLUME:/run/secrets:ro" \
  -e DATABASE_URL=postgres://postgres:develop@127.0.0.1:15450/postgres \
  -e PUBLIC_BASE_URL=https://emumet.e2e.example \
  -e HTTP_LISTEN_ADDR=127.0.0.1:18080 \
  -e HYDRA_ISSUER_URL=http://127.0.0.1:14444/ \
  -e HYDRA_ADMIN_URL=http://127.0.0.1:14446 \
  -e KRATOS_PUBLIC_URL=http://127.0.0.1:14433 \
  -e KETO_READ_URL=http://127.0.0.1:14466 \
  -e KETO_WRITE_URL=http://127.0.0.1:14467 \
  -e EXPECTED_AUDIENCE=account \
  -e WORKER_ID=1 \
  -e AWS_EC2_METADATA_DISABLED=true \
  -e EMUMET_FILE_LOG_ENABLED=false \
  -e RUST_LOG=info \
  "$IMAGE" >/dev/null
wait_http http://127.0.0.1:18080/ 180
if [[ "$(docker inspect -f '{{.State.Running}}' "$EMUMET_CONTAINER")" != "true" ]]; then
  docker logs "$EMUMET_CONTAINER" >&2
  exit 1
fi

# 3. The BFF under test (real mode), built like scripts/dev.sh does.
bunx spago bundle --platform browser --module Client --outfile dist/app.js
bunx spago bundle --platform node --module Server --outfile dist/server.js --bundle-type module
bunx @tailwindcss/cli -i src/style.css -o dist/style.css
HYDRA_ADMIN_URL=http://127.0.0.1:14445 APP_ORIGIN="$E2E_BFF_ORIGIN" bun scripts/register-hydra-client.ts
COOKIE_SECRET_BASE64="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"))')" \
USE_MOCK=false APP_ORIGIN="$E2E_BFF_ORIGIN" \
KRATOS_PUBLIC_URL=http://127.0.0.1:14433 HYDRA_PUBLIC_URL=http://127.0.0.1:14444 \
EMUMET_API_URL=http://127.0.0.1:18081 EMUMET_PUBLIC_HOST=emumet.e2e.example \
  bun index.ts >"$LOG_DIR/bff.log" 2>&1 &
PIDS+=($!)
wait_http "$E2E_BFF_ORIGIN/" 60

# 4. Tests. Phase 1: normal flow, conflicts and failures, the same tab and the accounts, the switch of the account, the logout and the 404 of /admin (consent request TTL 5 minutes).
RESULT=0
E2E_REPORT_DIR=playwright-report/phase-1-flows bunx playwright test --config e2e/playwright.config.ts consent-roundtrip conflict-failure same-tab-and-accounts 'switch-account\.spec' 'logout\.spec' 'admin-not-found\.spec' || RESULT=1
# Phase 2: only the expiry (C) and the TTL measurement, against a Hydra with a short consent request TTL.
E2E_CONSENT_TTL=20s "${COMPOSE[@]}" up -d --force-recreate --no-deps --wait --wait-timeout 120 hydra
E2E_CONSENT_TTL=20s E2E_REPORT_DIR=playwright-report/phase-2-expiry bunx playwright test --config e2e/playwright.config.ts --output e2e/test-results/artifacts-expiry expiry || RESULT=1

if grep -Eq 'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|"(access_token|refresh_token|id_token)"[[:space:]]*:' "$LOG_DIR/bff.log"; then
  echo "Token-shaped data detected in BFF logs (contents suppressed)" >&2
  exit 1
fi
echo "== measurements =="
cat "$LOG_DIR/measurements.jsonl"
exit "$RESULT"
