// Real-stack endpoints of apps/emumet-web/scripts/e2e-real.sh (Emumet's own e2e/post-relay stack + the Emumet
// image + the emumet-web BFF + a fault-injecting proxy). Everything is on 127.0.0.1.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const BFF = process.env.E2E_BFF_ORIGIN ?? "http://127.0.0.1:3000";
export const EMUMET = "http://127.0.0.1:18080";
export const HYDRA_PUBLIC = "http://127.0.0.1:14444";
export const HYDRA_ADMIN = "http://127.0.0.1:14445";
export const KRATOS_ADMIN = "http://127.0.0.1:14434";
export const PROXY_CONTROL = "http://127.0.0.1:18090";
export const SIGN_AUDIENCE = "https://emumet.e2e.example/internal/emumet/sign";
export const LINK_SCOPE = "openid offline_access emumet:sign emumet:receive.inbox emumet:forward.outbox emumet:receive.inbox.private";
export const PASSWORD = "U3-e2e-Password-9137!";
const PROJECT = process.env.E2E_COMPOSE_PROJECT ?? "emumet-link-consent-e2e";
const PG_CONTAINER = `${PROJECT}-postgres-1`;
const HYDRA_CONTAINER = `${PROJECT}-hydra-1`;

export function rand(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 10);
}

/** Measured values (Hydra behaviour, same-tab round trips). Printed and kept as an artifact. */
export function record(key: string, value: unknown): void {
  const line = JSON.stringify({ key, value });
  console.log(`[measure] ${line}`);
  mkdirSync("e2e/test-results", { recursive: true });
  appendFileSync("e2e/test-results/measurements.jsonl", `${line}\n`);
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function json(response: Response): Promise<any> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ---------------------------------------------------------------- Kratos / Hydra

export async function createIdentity(email: string): Promise<void> {
  const response = await fetch(`${KRATOS_ADMIN}/admin/identities`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ schema_id: "default", traits: { email }, credentials: { password: { config: { password: PASSWORD } } } }),
  });
  if (response.status !== 201) throw new Error(`identity creation failed: ${response.status} ${await response.text()}`);
}

export type LinkClient = {
  readonly id: string;
  readonly name: string;
  readonly origin: string;
  readonly redirectUri: string;
  /** Resolves with the query of the next callback the browser makes to this client. */
  readonly nextCallback: () => Promise<URLSearchParams>;
  readonly close: () => void;
};

async function startCallbackServer(): Promise<{ server: Server; port: number; next: () => Promise<URLSearchParams> }> {
  const waiting: Array<(query: URLSearchParams) => void> = [];
  const arrived: URLSearchParams[] = [];
  const server = createServer((request, response) => {
    const query = new URL(request.url ?? "/", "http://127.0.0.1").searchParams;
    const resolve = waiting.shift();
    if (resolve === undefined) arrived.push(query);
    else resolve(query);
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>client callback</title><body data-client-callback>client callback</body>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const next = (): Promise<URLSearchParams> => {
    const query = arrived.shift();
    if (query !== undefined) return Promise.resolve(query);
    return new Promise((resolve) => waiting.push(resolve));
  };
  return { server, port: (server.address() as AddressInfo).port, next };
}

async function registerClient(body: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${HYDRA_ADMIN}/admin/clients`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status !== 201) throw new Error(`Hydra client registration failed: ${response.status} ${await response.text()}`);
}

/** A "home" service: a public Hydra client with metadata.origin, as the link consent expects. */
export async function newLinkClient(label = "home"): Promise<LinkClient> {
  const id = `u3-${label}-${rand()}`;
  const origin = `https://${id}.e2e.example`;
  const callback = await startCallbackServer();
  const redirectUri = `http://127.0.0.1:${callback.port}/callback`;
  await registerClient({
    client_id: id,
    client_name: `U3 ${id}`,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    redirect_uris: [redirectUri],
    scope: LINK_SCOPE,
    token_endpoint_auth_method: "none",
    audience: [SIGN_AUDIENCE],
    metadata: { origin },
  });
  return { id, name: `U3 ${id}`, origin, redirectUri, nextCallback: callback.next, close: () => callback.server.close() };
}

/** A skip_consent client that yields an `account`-audience token of the signed-in user (to call Emumet's owner API). */
export async function newApiClient(): Promise<LinkClient> {
  const id = `u3-api-${rand()}`;
  const callback = await startCallbackServer();
  const redirectUri = `http://127.0.0.1:${callback.port}/callback`;
  await registerClient({
    client_id: id,
    grant_types: ["authorization_code"],
    response_types: ["code"],
    redirect_uris: [redirectUri],
    scope: "openid",
    token_endpoint_auth_method: "none",
    audience: ["account"],
    skip_consent: true,
  });
  return { id, name: id, origin: "", redirectUri, nextCallback: callback.next, close: () => callback.server.close() };
}

export function authorizeUrl(client: LinkClient, options: { scope?: string; audience?: string | null; prompt?: string } = {}): string {
  const query = new URLSearchParams({
    client_id: client.id,
    response_type: "code",
    scope: options.scope ?? LINK_SCOPE,
    redirect_uri: client.redirectUri,
    state: `state-${rand()}`,
  });
  const audience = options.audience === undefined ? SIGN_AUDIENCE : options.audience;
  if (audience !== null) query.set("audience", audience);
  if (options.prompt !== undefined) query.set("prompt", options.prompt);
  return `${HYDRA_PUBLIC}/oauth2/auth?${query}`;
}

export type Tokens = { readonly access: string; readonly refresh: string | null; readonly claims: any };

export function claimsOf(jwt: string): any {
  const payload = jwt.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

export async function exchange(client: LinkClient, code: string): Promise<Tokens> {
  const response = await fetch(`${HYDRA_PUBLIC}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: client.redirectUri, client_id: client.id }),
  });
  const body = await json(response);
  if (response.status !== 200) throw new Error(`token exchange failed: ${response.status} ${JSON.stringify(body)}`);
  return { access: body.access_token, refresh: body.refresh_token ?? null, claims: claimsOf(body.access_token) };
}

export async function consentRequestStatus(challenge: string): Promise<number> {
  const response = await fetch(`${HYDRA_ADMIN}/admin/oauth2/auth/requests/consent?consent_challenge=${encodeURIComponent(challenge)}`);
  await response.text();
  return response.status;
}

// ---------------------------------------------------------------- Postgres (read-only checks)

function psql(sql: string): string {
  return execFileSync("docker", ["exec", PG_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-Atc", sql], { encoding: "utf8" }).trim();
}

function quoted(value: string): string {
  if (!/^[A-Za-z0-9_.:-]+$/.test(value)) throw new Error(`unsafe SQL literal: ${value}`);
  return `'${value}'`;
}

/** `link_consented` audits of the links of one client (one per committed consent, skip included). */
export function auditCount(clientId: string): number {
  return Number(psql(`select count(*) from link_audits a join profile_links l on l.id = a.link_id where l.client_id = ${quoted(clientId)} and a.kind = 'link_consented'`));
}

export function linkCount(clientId: string): number {
  return Number(psql(`select count(*) from profile_links where client_id = ${quoted(clientId)}`));
}

export function attemptStates(clientId: string): string[] {
  const out = psql(`select state from link_consent_attempts where client_id = ${quoted(clientId)} order by committed_at`);
  return out === "" ? [] : out.split("\n");
}

// ---------------------------------------------------------------- Hydra container control

export async function waitHydraReady(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(`${HYDRA_PUBLIC}/health/ready`)).status === 200) return;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  throw new Error("Hydra did not become ready");
}

export function stopHydra(): void {
  execFileSync("docker", ["stop", HYDRA_CONTAINER], { stdio: "ignore" });
}

export async function startHydra(): Promise<void> {
  execFileSync("docker", ["start", HYDRA_CONTAINER], { stdio: "ignore" });
  await waitHydraReady();
}

// ---------------------------------------------------------------- Fault-injecting proxy (e2e/fault-proxy.ts)

export type ProxyRule = { readonly listener: "bff" | "hydra"; readonly method: string; readonly path: string; readonly action: "drop-response" | "reset"; readonly times: number };
export type ProxyLogEntry = {
  readonly listener: string;
  readonly method: string;
  readonly path: string;
  readonly status: number | null;
  readonly outcome: string;
  /** The `code` of a problem+json answer (null for any other answer). */
  readonly code: string | null;
  /** SHA-256 of the request body (null when empty): a resent submission has the same digest, a new one a different one. */
  readonly requestDigest: string | null;
};

export async function addRule(rule: ProxyRule): Promise<void> {
  const response = await fetch(`${PROXY_CONTROL}/rules`, { method: "POST", body: JSON.stringify(rule) });
  if (response.status !== 204) throw new Error(`proxy rule rejected: ${response.status}`);
}

export async function clearRules(): Promise<void> {
  await fetch(`${PROXY_CONTROL}/rules`, { method: "DELETE" });
}

export async function resetLog(): Promise<void> {
  await fetch(`${PROXY_CONTROL}/log`, { method: "DELETE" });
}

export async function proxyLog(): Promise<ProxyLogEntry[]> {
  return (await (await fetch(`${PROXY_CONTROL}/log`)).json()) as ProxyLogEntry[];
}

export function entriesOf(log: readonly ProxyLogEntry[], listener: string, method: string, path: string): ProxyLogEntry[] {
  return log.filter((entry) => entry.listener === listener && entry.method === method && entry.path === path);
}

export const LINK_POST = "/oauth2/consent/link";
export const HYDRA_ACCEPT = "/admin/oauth2/auth/requests/consent/accept";
