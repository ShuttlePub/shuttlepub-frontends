#!/usr/bin/env bash
# Real E2E of emumet-web: the real BFF, the Emumet server, Hydra v2.3.0, Kratos and mailpit (mail code login, link consent).
#
#   EMUMET_CORE_DIR=<checkout of ShuttlePub/Emumet at e2e/emumet-revision> bash e2e/run.sh [--phase <name>]   (from apps/emumet-web)
#
# Without --phase (CI): fb0 (positive) → flows → auth-hourly (real time, about 16 minutes) → expiry.
# --phase fb0 runs both FB-0 controls; --phase flows | auth-hourly | expiry one phase; --phase totp the isolated TOTP
# runner (E2E_TOTP_MODE=auto by default, see e2e/TOTP-MANUAL.md).
#
# Tools that must be on PATH (checked below, before anything is started):
#   docker (with the compose plugin), bun, curl, git, openssl,
#   purs 0.15.15 and esbuild (spago bundle runs both; the bundles are built by this script).
# Either enter the repository's Nix dev shell (`nix develop`, or direnv with the repository's .envrc), which provides purs, spago and esbuild,
# or set them up as CI does: purs 0.15.15 (purescript-contrib/setup-purescript) and esbuild (the copy under apps/ui-catalog/node_modules/.bin
# after `bun install --frozen-lockfile --ignore-scripts`, appended to the END of PATH so that its purs shim never hides the real purs).
# Also needed once: `bun install --frozen-lockfile` at the repository root, then `bunx playwright install chromium` in apps/emumet-web.
#
# Reused as it is: Emumet's own e2e/post-relay/compose.yml (PostgreSQL, Kratos, Hydra, Keto) and Emumet's own Dockerfile.
# New: e2e/compose.override.yml (one network namespace, mailpit with STARTTLS, Emumet, the BFF), the fault-injecting proxy
# and the Playwright tests. Every secret below is a throw-away value generated for this run only.
# The compose project (E2E_COMPOSE_PROJECT, default flowc-emumet-web-e2e) must start with `flowc-`.
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "$APP_DIR/../.." && pwd)"
cd "$APP_DIR"

PHASE=all
if [[ "${1:-}" == "--phase" ]]; then PHASE="${2:?--phase needs a name}"; shift 2; fi
case "$PHASE" in all | fb0 | flows | passkey-uv | auth-hourly | expiry | totp) ;; *) echo "unknown phase: $PHASE" >&2; exit 1 ;; esac
if (($# > 0)); then echo "unknown argument: $1" >&2; exit 1; fi
# The passkey and registration E2E (their specs in the flows and AU-4's phase) are switched here only:
# E2E_PASSKEY_SIGNUP=off leaves them out. --phase passkey-uv runs its phase whatever this says.
PASSKEY_SIGNUP="${E2E_PASSKEY_SIGNUP:-on}"
[[ "$PASSKEY_SIGNUP" == on || "$PASSKEY_SIGNUP" == off ]] || { echo "E2E_PASSKEY_SIGNUP is on or off" >&2; exit 1; }

EMUMET_CORE_DIR="$(cd "${EMUMET_CORE_DIR:?Set EMUMET_CORE_DIR to the pinned Emumet checkout}" && pwd)"
export EMUMET_CORE_DIR
EXPECTED_REV="$(<"$APP_DIR/e2e/emumet-revision")"
[[ "$EXPECTED_REV" =~ ^[0-9a-f]{40}$ ]]
ACTUAL_REV="$(git -C "$EMUMET_CORE_DIR" rev-parse HEAD)"
if [[ "$ACTUAL_REV" != "$EXPECTED_REV" ]]; then
  echo "Emumet revision differs from e2e/emumet-revision" >&2
  exit 1
fi
git -C "$EMUMET_CORE_DIR" diff --quiet HEAD -- Cargo.toml Cargo.lock kernel application driver server migrations

export E2E_COMPOSE_PROJECT="${E2E_COMPOSE_PROJECT:-flowc-emumet-web-e2e}"
[[ "$E2E_COMPOSE_PROJECT" =~ ^flowc-[a-z0-9_-]+$ ]] || { echo "E2E_COMPOSE_PROJECT must start with flowc-" >&2; exit 1; }
export E2E_BFF_ORIGIN="http://localhost:3000"
export NODE_OPTIONS="--dns-result-order=ipv4first ${NODE_OPTIONS:-}"
export EMUMET_E2E_IMAGE="${EMUMET_E2E_IMAGE:-shuttlepub-emumet-link-e2e:${EXPECTED_REV:0:12}}"
export E2E_BFF_IMAGE="$E2E_COMPOSE_PROJECT-bff-image"
export E2E_MAIL_FROM="Emumet <no-reply@emumet.e2e.example>"
E2E_PERMIT_SECRET="permit-$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
E2E_COOKIE_SECRET="$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"))')"
E2E_REGISTRATION_HOOK_SECRET="registration-$(bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))')"
export E2E_PERMIT_SECRET E2E_COOKIE_SECRET E2E_REGISTRATION_HOOK_SECRET
# The courier's Bearer is the fixed test value of Emumet's post-relay kratos.yml.
COURIER_SECRET=post-relay-e2e-courier-fixture-not-a-secret
SECRETS_VOLUME="$E2E_COMPOSE_PROJECT-secrets"
TLS_VOLUME="$E2E_COMPOSE_PROJECT-tls"
TOTP_VOLUME="$E2E_COMPOSE_PROJECT-totp-results"
# Marks the TOTP runner of this run: cleanup removes by this label, never a container that merely has the same name.
RUNNER_LABEL="flowc.e2e.run=$(bun -e 'console.log(crypto.randomUUID())')"
NETNS="$E2E_COMPOSE_PROJECT-netns-1"
EMUMET_CONTAINER="$E2E_COMPOSE_PROJECT-emumet"
BFF_CONTAINER="$E2E_COMPOSE_PROJECT-bff"
COMPOSE=(docker compose -p "$E2E_COMPOSE_PROJECT" -f "$EMUMET_CORE_DIR/e2e/post-relay/compose.yml" -f "$APP_DIR/e2e/compose.override.yml")
HELPER_IMAGE=docker.io/library/debian:bookworm-slim
LOG_DIR="$APP_DIR/e2e/test-results"
REPORT_DIR="$APP_DIR/e2e/playwright-report"
PUBLISHED_PORTS="3000 3900 14434 14444 14445 14466 14467 15450 18025 18080 18090"
TLS_DIR=""
FOLLOWER=""

missing=()
for tool in docker bun curl git openssl purs esbuild; do
  command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
done
if ((${#missing[@]} > 0)); then
  echo "Missing on PATH: ${missing[*]} (see the header of this script: purs 0.15.15 and esbuild are needed for the bundles)" >&2
  exit 1
fi
docker compose version >/dev/null 2>&1 || { echo "docker compose (the compose plugin) is required" >&2; exit 1; }
bash "$APP_DIR/e2e/check-helpers.sh"

for port in $PUBLISHED_PORTS; do
  if (echo >"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "Port $port is occupied; refusing to touch another stack." >&2
    exit 1
  fi
done
left_of_project() {
  docker ps -aq --filter "label=com.docker.compose.project=$E2E_COMPOSE_PROJECT"
  docker network ls -q --filter "label=com.docker.compose.project=$E2E_COMPOSE_PROJECT"
  docker volume ls -q --filter "name=^${E2E_COMPOSE_PROJECT}[_-]"
}
if [[ -n "$(left_of_project)" ]]; then
  echo "Containers, networks or volumes of $E2E_COMPOSE_PROJECT already exist; remove them first." >&2
  exit 1
fi

cleanup() {
  result=$?
  mkdir -p "$LOG_DIR"
  if [[ -n "$FOLLOWER" ]]; then kill "$FOLLOWER" 2>/dev/null || true; fi
  docker logs "$EMUMET_CONTAINER" >"$LOG_DIR/emumet.log" 2>&1 || true
  docker logs "$BFF_CONTAINER" >"$LOG_DIR/bff.log" 2>&1 || true
  "${COMPOSE[@]}" logs --no-color >"$LOG_DIR/stack.log" 2>&1 || true
  docker ps -aq --filter "label=$RUNNER_LABEL" | xargs -r docker rm -f >/dev/null 2>&1 || true
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker volume rm -f "$SECRETS_VOLUME" "$TLS_VOLUME" "$TOTP_VOLUME" >/dev/null 2>&1 || true
  if [[ -n "$TLS_DIR" ]]; then rm -rf "$TLS_DIR"; fi
  if [[ -n "$(left_of_project)" ]]; then
    echo "Cleanup left containers, networks or volumes of $E2E_COMPOSE_PROJECT" >&2
    result=1
  fi
  exit "$result"
}
trap cleanup EXIT
rm -rf "$LOG_DIR" "$REPORT_DIR"
mkdir -p "$LOG_DIR"

wait_http() {
  local url="$1" tries="${2:-120}" code
  for ((i = 0; i < tries; i++)); do
    code="$(curl --silent --output /dev/null --write-out '%{http_code}' "$url" || true)"
    if [[ "$code" != "000" ]]; then return 0; fi
    sleep 1
  done
  echo "$url did not answer" >&2
  return 1
}

# Only named volumes of this project (or tmpfs), no anonymous volume, only the read-only configuration binds of the two
# compose files, and each service publishes exactly its own ports, all on 127.0.0.1.
verify_stack() {
  local ids
  ids="$(docker ps -aq --filter "label=com.docker.compose.project=$E2E_COMPOSE_PROJECT")"
  # shellcheck disable=SC2086
  docker inspect $ids | bun -e '
    const { E2E_COMPOSE_PROJECT: project, EMUMET_CORE_DIR: core, E2E_KRATOS_CONFIG: kratosConfig } = process.env;
    const binds = new Set([
      "docker-entrypoint-initdb.d", "e2e/post-relay/hydra.yml", "ory/keto", "ory/kratos/courier.jsonnet",
      "ory/kratos/identity.schema.json", "ory/kratos/settings-hook-passkey.jsonnet", "ory/kratos/registration-hook.jsonnet",
      "ory/kratos/registration-hook-passkey.jsonnet",
    ].map((path) => `${core}/${path}`).concat(kratosConfig));
    const published = {
      "bff-mock": "3900", keto: "14466 14467", mailpit: "18025", netns: "14434 14444 14445 18080 18090 3000", postgres: "15450",
    };
    const problems = [];
    for (const container of JSON.parse(await Bun.stdin.text())) {
      for (const mount of container.Mounts) {
        const named = mount.Type === "volume" && (mount.Name.startsWith(`${project}_`) || mount.Name.startsWith(`${project}-`));
        const baseBind = mount.Type === "bind" && binds.has(mount.Source) && !mount.RW;
        if (!named && !baseBind && mount.Type !== "tmpfs") problems.push(`${container.Name}: ${mount.Type} ${mount.Name ?? mount.Source}`);
      }
      const bindings = Object.values(container.HostConfig.PortBindings ?? {}).flatMap((list) => list ?? []);
      const actual = bindings.map((binding) => binding.HostPort).sort().join(" ");
      const expected = published[container.Config.Labels["com.docker.compose.service"]] ?? "";
      if (actual !== expected || bindings.some((binding) => binding.HostIp !== "127.0.0.1")) {
        problems.push(`${container.Name}: published ${bindings.map((binding) => `${binding.HostIp}:${binding.HostPort}`).join(" ") || "nothing"}`);
      }
    }
    if (problems.length > 0) { console.error(problems.join("\n")); process.exit(1); }
  '
}

# 1. Images: Emumet (Emumet's own Dockerfile), the bundles and the BFF.
docker build --build-arg "EMUMET_REVISION=$EXPECTED_REV" -t "$EMUMET_E2E_IMAGE" "$EMUMET_CORE_DIR"
bunx spago bundle --platform browser --module Client --outfile dist/app.js
bunx spago bundle --platform node --module Server --outfile dist/server.js --bundle-type module
bunx @tailwindcss/cli -i src/style.css -o dist/style.css
docker build -f "$APP_DIR/e2e/Bff.Containerfile" -t "$E2E_BFF_IMAGE" "$ROOT_DIR"

# 2. A test CA (one day) and mailpit's certificate. Emumet trusts it through SSL_CERT_FILE: the image's own CA bundle plus
#    the test CA (FB-0 compares it with the image's bundle alone).
TLS_DIR="$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=flowc e2e test CA" -keyout "$TLS_DIR/ca.key" -out "$TLS_DIR/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=mailpit" -keyout "$TLS_DIR/mailpit.key" -out "$TLS_DIR/mailpit.csr" 2>/dev/null
openssl x509 -req -in "$TLS_DIR/mailpit.csr" -CA "$TLS_DIR/ca.crt" -CAkey "$TLS_DIR/ca.key" -CAcreateserial -days 1 \
  -extfile <(printf 'subjectAltName=DNS:mailpit\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n') -out "$TLS_DIR/mailpit.crt" 2>/dev/null
docker run --rm --entrypoint cat "$EMUMET_E2E_IMAGE" /etc/ssl/certs/ca-certificates.crt >"$TLS_DIR/system.pem"

write_bundle() { # positive: with the test CA; negative: the image's CA bundle alone.
  local files=(system.pem)
  if [[ "$1" == positive ]]; then files+=(ca.crt); fi
  (cd "$TLS_DIR" && cat "${files[@]}") >"$TLS_DIR/bundle.pem"
  tar -C "$TLS_DIR" --owner=0 --group=0 -c bundle.pem mailpit.crt mailpit.key |
    docker run --rm -i -v "$TLS_VOLUME:/s" --user 0 "$HELPER_IMAGE" sh -c 'tar -x -C /s && chmod 644 /s/bundle.pem /s/mailpit.crt && chmod 600 /s/mailpit.key'
}
write_bundle positive
export E2E_KRATOS_CONFIG="$TLS_DIR/kratos.yml"
bun e2e/kratos-config.ts >"$E2E_KRATOS_CONFIG"

# 3. The master key password exists only for this run, in a volume owned by the image's UID (as Emumet's own e2e does).
MASTER_PASSWORD="e2e-only-$(bun -e 'console.log(crypto.randomUUID())')"
printf '%s' "$MASTER_PASSWORD" | docker run --rm -i -v "$SECRETS_VOLUME:/s" --user 0 "$HELPER_IMAGE" \
  sh -c 'cat > /s/master-key-password && chown 10001:10001 /s/master-key-password && chmod 600 /s/master-key-password'

# 4. The stack. netns holds the shared namespace and is never recreated.
chmod 644 "$EMUMET_CORE_DIR/e2e/post-relay/hydra.yml" "$E2E_KRATOS_CONFIG" "$EMUMET_CORE_DIR"/ory/kratos/*.jsonnet "$EMUMET_CORE_DIR/ory/kratos/identity.schema.json"
export E2E_CONSENT_TTL=5m
"${COMPOSE[@]}" up -d --wait --wait-timeout 180 netns postgres kratos hydra keto mailpit fault-proxy

start_emumet() {
  "${COMPOSE[@]}" up -d --force-recreate --no-deps emumet
  wait_http http://127.0.0.1:18080/ 180
  if [[ "$(docker inspect -f '{{.State.Running}}' "$EMUMET_CONTAINER")" != "true" ]]; then
    docker logs "$EMUMET_CONTAINER" >&2
    return 1
  fi
}
start_emumet
verify_stack

sql() { # <sql> <variable=value>...: the SQL goes to psql on stdin so that :'variable' is quoted by psql.
  local statement="$1" args=()
  shift
  for pair in "$@"; do args+=(-v "$pair"); done
  docker exec -i "$E2E_COMPOSE_PROJECT-postgres-1" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -tA "${args[@]}" <<<"$statement"
}

# FB-0: one mail through the internal listener. positive: sent within 30 seconds, one mail. negative (the test CA is not
# trusted): an attempt fails in STARTTLS for this row (lettre reports a failed certificate check as a connection failure,
# so the reason is ConnectFailed or SmtpTlsFailure), the row is not sent and no mail arrives.
fb0() {
  local control="$1" recipient permit id status attempts line="" deadline mails
  write_bundle "$control"
  start_emumet
  recipient="fb0-$control-$(bun -e 'console.log(crypto.randomUUID().slice(0, 8))')@u3-e2e.example"
  permit="$(docker exec -e PERMIT_SECRET="$E2E_PERMIT_SECRET" -e COURIER_SECRET="$COURIER_SECRET" "$NETNS" bun e2e/fb0.ts "$recipient" |
    bun -e 'console.log(JSON.parse(await Bun.stdin.text()).permitId)')"
  id="$(sql "SELECT id FROM auth_mail_outbox WHERE permit_id = :'permit'" "permit=$permit")"
  [[ "$id" =~ ^[0-9]+$ ]] || { echo "FB-0 $control: no outbox row for the permit" >&2; return 1; }
  deadline=$((SECONDS + 30))
  while ((SECONDS < deadline)); do
    IFS='|' read -r status attempts <<<"$(sql "SELECT status, attempts FROM auth_mail_outbox WHERE id = $id")"
    line="$(docker logs "$EMUMET_CONTAINER" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -E "auth mail delivery attempt failed.* outbox_id=$id " | head -1 || true)"
    if [[ "$control" == positive && "$status" == sent ]]; then break; fi
    if [[ "$control" == negative && "$attempts" -ge 1 && -n "$line" ]]; then break; fi
    sleep 1
  done
  mails="$(curl --silent --fail --get http://127.0.0.1:18025/api/v1/search --data-urlencode "query=to:\"$recipient\"" |
    bun -e 'console.log(JSON.parse(await Bun.stdin.text()).messages_count)')"
  echo "FB-0 $control (CA by SSL_CERT_FILE): row $id status=$status attempts=$attempts mails=$mails $(date -u +%FT%TZ) ${line#*auth mail delivery attempt failed}"
  if [[ "$control" == positive ]]; then
    [[ "$status" == sent && "$mails" == 1 ]] || { echo "FB-0 positive failed" >&2; return 1; }
  else
    [[ "$status" != sent && "$attempts" -ge 1 && "$mails" == 0 ]] &&
      grep -Eq " reason=(ConnectFailed|SmtpTlsFailure) stage=StartTls( |$)" <<<"$line" || { echo "FB-0 negative failed: $line" >&2; return 1; }
  fi
}

if [[ "$PHASE" == fb0 ]]; then
  fb0 positive
  fb0 negative
  exit 0
fi
if [[ "$PHASE" == all ]]; then fb0 positive; fi

# 5. The BFF under test (real mode) and the mock BFF of AE-R.
HYDRA_ADMIN_URL=http://127.0.0.1:14445 APP_ORIGIN="$E2E_BFF_ORIGIN" bun scripts/register-hydra-client.ts
"${COMPOSE[@]}" up -d --no-deps bff bff-mock
docker logs -f "$BFF_CONTAINER" >"$LOG_DIR/bff.log" 2>&1 &
FOLLOWER=$!
wait_http http://127.0.0.1:3000/ 60
wait_http http://127.0.0.1:3900/ 60
verify_stack

RESULT=0
# Each phase has its own artifact and report folders (absolute paths); a phase without tests fails.
playwright_phase() {
  local name="$1" started=$SECONDS
  shift
  E2E_REPORT_DIR="$REPORT_DIR/phase-$name" bunx playwright test --config e2e/playwright.config.ts --project chromium --output "$LOG_DIR/artifacts-$name" "$@" || RESULT=1
  echo "phase $name took $((SECONDS - started))s"
}

# Phase 1: the flows (consent request TTL 5 minutes).
if [[ "$PHASE" == all || "$PHASE" == flows ]]; then
  signup_specs=()
  if [[ "$PASSKEY_SIGNUP" == on ]]; then signup_specs=('auth-passkey\.spec' 'auth-registration\.spec'); fi
  playwright_phase flows consent-roundtrip conflict-failure same-tab-and-accounts 'switch-account\.spec' 'logout\.spec' 'admin-not-found\.spec' \
    kratos-unreachable audit-selftest auth-code-login auth-recovery auth-mock "${signup_specs[@]}"
fi
# AU-4: only here the BFF reaches Kratos' public API through the counting listener of the fault proxy (plan 2.11).
# A recreated BFF starts a new log: the one so far is kept for the check at the end.
if [[ ("$PHASE" == all && "$PASSKEY_SIGNUP" == on) || "$PHASE" == passkey-uv ]]; then
  docker logs "$BFF_CONTAINER" >"$LOG_DIR/bff-before-passkey-uv.log" 2>&1 || { echo "the BFF log cannot be read" >&2; exit 1; }
  E2E_BFF_KRATOS_URL=http://127.0.0.1:14435 "${COMPOSE[@]}" up -d --force-recreate --no-deps bff
  wait_http http://127.0.0.1:3000/ 60
  playwright_phase passkey-uv 'passkey-uv\.spec'
  docker logs "$BFF_CONTAINER" >"$LOG_DIR/bff-passkey-uv.log" 2>&1 || { echo "the BFF log cannot be read" >&2; exit 1; }
  "${COMPOSE[@]}" up -d --force-recreate --no-deps bff
  wait_http http://127.0.0.1:3000/ 60
fi
# AE-6: the limits of the mail in real time (no permit reset, no seeding).
if [[ "$PHASE" == all || "$PHASE" == auth-hourly ]]; then
  playwright_phase auth-hourly auth-hourly
fi
# Phase 2: the expiry and the TTL measurement against a Hydra with a short consent request TTL, and FB-1 (g).
if [[ "$PHASE" == all || "$PHASE" == expiry ]]; then
  E2E_CONSENT_TTL=20s "${COMPOSE[@]}" up -d --force-recreate --no-deps --wait --wait-timeout 120 hydra
  wait_http http://127.0.0.1:14444/health/ready 60
  E2E_CONSENT_TTL=20s playwright_phase expiry expiry kratos-unreachable
fi

# The isolated TOTP runner (FB-6): its own network, no docker socket, read-only, and no way to Kratos' public API.
if [[ "$PHASE" == totp ]]; then
  export E2E_TOTP_MODE="${E2E_TOTP_MODE:-auto}"
  [[ "$E2E_TOTP_MODE" == auto ]] || { echo "--phase totp runs the runner (E2E_TOTP_MODE=auto); manual: see e2e/TOTP-MANUAL.md" >&2; exit 1; }
  RUNNER_IMAGE="$E2E_COMPOSE_PROJECT-totp-image"
  docker build -f "$APP_DIR/e2e/Runner.Containerfile" -t "$RUNNER_IMAGE" "$ROOT_DIR"
  netns_ip="$(docker inspect -f "{{(index .NetworkSettings.Networks \"$E2E_COMPOSE_PROJECT-totp\").IPAddress}}" "$NETNS")"
  docker volume create "$TOTP_VOLUME" >/dev/null
  # AU-3: an identity with a passkey and an authenticator app, prepared here (the runner cannot reach Kratos' public API).
  E2E_TOTP_HOLDER_FILE="$TLS_DIR/totp-holder.json" E2E_REPORT_DIR="$REPORT_DIR/phase-totp-holder" \
    bunx playwright test --config e2e/playwright.config.ts --project real-totp-holder --output "$LOG_DIR/artifacts-totp-holder"
  docker run --rm --name "$E2E_COMPOSE_PROJECT-totp-runner" --label "$RUNNER_LABEL" --network "$E2E_COMPOSE_PROJECT-totp" \
    --read-only --cap-drop ALL --security-opt no-new-privileges --shm-size 512m \
    --tmpfs /tmp:rw,exec,mode=1777 --tmpfs /home/pwuser:rw,mode=1777 \
    -v "$TOTP_VOLUME:/results" -e E2E_TOTP_MODE=auto -e NETNS_IP="$netns_ip" -e E2E_NETNS_ADDRESSES="$netns_ip" \
    -e E2E_TOTP_HOLDER="$(<"$TLS_DIR/totp-holder.json")" \
    "$RUNNER_IMAGE" || RESULT=1
  mkdir -p "$LOG_DIR/totp"
  docker run --rm -v "$TOTP_VOLUME:/r:ro" "$HELPER_IMAGE" tar -C /r -c . | tar -x -C "$LOG_DIR/totp"
fi

# The product's own check: no token shaped data in the BFF's log. The whole log is taken again from the container.
kill "$FOLLOWER" 2>/dev/null || true
wait "$FOLLOWER" 2>/dev/null || true
FOLLOWER=""
docker logs "$BFF_CONTAINER" >"$LOG_DIR/bff.log" 2>&1 || { echo "the BFF log cannot be read" >&2; exit 1; }
if grep -Eq 'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|"(access_token|refresh_token|id_token)"[[:space:]]*:' "$LOG_DIR"/bff*.log; then
  echo "Token-shaped data detected in BFF logs (contents suppressed)" >&2
  exit 1
fi
if [[ -f "$LOG_DIR/measurements.jsonl" ]]; then
  echo "== measurements =="
  cat "$LOG_DIR/measurements.jsonl"
fi
exit "$RESULT"
