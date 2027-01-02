// Fault-injecting reverse proxy for the real E2E (test infrastructure only).
//
//   bff   :18081 -> Emumet     :18080   (the BFF's EMUMET_API_URL)
//   hydra :14446 -> Hydra admin :14445  (Emumet's HYDRA_ADMIN_URL)
//   kratos :14435 -> Kratos public :14433  (count only, no rule: the BFF's KRATOS_PUBLIC_URL in the AU-4 phase)
//
// A rule matches (listener, method, path) and fires `times` times:
//   drop-response  forwards the request, then closes the connection without answering
//                  (the response is lost although the upstream did its work)
//   reset          closes the connection without forwarding (the upstream is unreachable)
// Control API on :18090: POST /rules (JSON rule), DELETE /rules, GET /log, DELETE /log.
//
// The listeners are on 127.0.0.1 of the shared network namespace; the control API is on 0.0.0.0, because the tests on the
// host reach it through the published port. e2e/fault-proxy.test.ts starts the same proxy against stand-in upstreams.
//
// Every log entry also carries what the tests compare: `code` (the `code` of a problem+json answer, null otherwise) and
// `requestDigest` (SHA-256 of the request body, null for an empty body). A resent submission has the same digest; a new one does not.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Rule = { listener: string; method: string; path: string; action: "drop-response" | "reset"; times: number };
type Entry = {
  listener: string;
  method: string;
  path: string;
  status: number | null;
  outcome: string;
  code: string | null;
  requestDigest: string | null;
};

/** `countOnly`: forwards and logs, and nothing else (no rule applies, and no answer body is printed). */
export type Listener = { readonly name: string; readonly port: number; readonly target: string; readonly countOnly?: boolean };

const LISTENERS: readonly Listener[] = [
  { name: "bff", port: 18081, target: "http://127.0.0.1:18080" },
  { name: "hydra", port: 14446, target: "http://127.0.0.1:14445" },
  // AU-4 only (run.sh points the BFF here for that phase): counts the submissions that reach Kratos' public API.
  { name: "kratos", port: 14435, target: "http://127.0.0.1:14433", countOnly: true },
];

type State = { readonly rules: Rule[]; readonly log: Entry[] };

const HOP_BY_HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade"]);

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function digestOf(payload: Buffer): string | null {
  return payload.length === 0 ? null : createHash("sha256").update(payload).digest("hex");
}

function problemCode(data: Buffer): string | null {
  try {
    const parsed: unknown = JSON.parse(data.toString("utf8"));
    const code = typeof parsed === "object" && parsed !== null ? (parsed as { code?: unknown }).code : undefined;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

function take(rules: Rule[], listener: string, method: string, path: string): Rule | null {
  const rule = rules.find((candidate) => candidate.listener === listener && candidate.method === method && candidate.path === path && candidate.times > 0);
  if (rule === undefined) return null;
  rule.times -= 1;
  return rule;
}

async function handle({ rules, log }: State, listener: Listener, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const method = request.method ?? "GET";
  const url = request.url ?? "/";
  const path = url.split("?")[0] ?? url;
  const payload = await body(request);
  const requestDigest = digestOf(payload);
  const rule = listener.countOnly ? null : take(rules, listener.name, method, path);
  if (rule?.action === "reset") {
    log.push({ listener: listener.name, method, path, status: null, outcome: "reset", code: null, requestDigest });
    request.socket.destroy();
    return;
  }
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (HOP_BY_HOP.has(name) || value === undefined) continue;
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const upstream = await fetch(`${listener.target}${url}`, {
      method,
      headers,
      redirect: "manual",
      ...(method === "GET" || method === "HEAD" || payload.length === 0 ? {} : { body: new Uint8Array(payload) }),
    });
    const data = Buffer.from(await upstream.arrayBuffer());
    const code = problemCode(data);
    if (rule?.action === "drop-response") {
      log.push({ listener: listener.name, method, path, status: upstream.status, outcome: "response-dropped", code, requestDigest });
      request.socket.destroy();
      return;
    }
    log.push({ listener: listener.name, method, path, status: upstream.status, outcome: "forwarded", code, requestDigest });
    // Diagnostics for the CI artifact: the path without its query (challenges), and the body of a failure (a problem document).
    console.log(`${listener.name} ${method} ${path} ${upstream.status}${upstream.status >= 400 && !listener.countOnly ? ` ${data.toString("utf8", 0, 400)}` : ""}`);
    const out: Record<string, string | string[]> = {};
    upstream.headers.forEach((value, name) => {
      if (HOP_BY_HOP.has(name) || name === "content-encoding" || name === "set-cookie") return;
      out[name] = value;
    });
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length > 0) out["set-cookie"] = cookies;
    out["content-length"] = String(data.length);
    response.writeHead(upstream.status, out);
    response.end(data);
  } catch {
    log.push({ listener: listener.name, method, path, status: null, outcome: "upstream-unreachable", code: null, requestDigest });
    request.socket.destroy();
  }
}

export type FaultProxy = {
  /** The ports actually listened on (the given ports, or the ones picked for 0). */
  readonly ports: Readonly<Record<string, number>>;
  readonly controlPort: number;
  readonly close: () => Promise<void>;
};

async function listen(server: Server, port: number, host: string): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return (server.address() as AddressInfo).port;
}

export async function startFaultProxy(listeners: readonly Listener[], control: { port: number; host: string }): Promise<FaultProxy> {
  const state: State = { rules: [], log: [] };
  const { rules, log } = state;
  const servers: Server[] = [];
  const ports: Record<string, number> = {};
  for (const listener of listeners) {
    const server = createServer((request, response) => void handle(state, listener, request, response));
    servers.push(server);
    ports[listener.name] = await listen(server, listener.port, "127.0.0.1");
  }
  const controlServer = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status: number, value?: unknown): void => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(value === undefined ? undefined : JSON.stringify(value));
    };
    if (url.pathname === "/rules" && request.method === "POST") {
      const rule = JSON.parse((await body(request)).toString("utf8")) as Rule;
      if (listeners.some((listener) => listener.name === rule.listener && listener.countOnly)) return send(400);
      rules.push(rule);
      return send(204);
    }
    if (url.pathname === "/rules" && request.method === "DELETE") {
      rules.length = 0;
      return send(204);
    }
    if (url.pathname === "/log" && request.method === "GET") return send(200, log);
    if (url.pathname === "/log" && request.method === "DELETE") {
      log.length = 0;
      return send(204);
    }
    return send(404);
  });
  servers.push(controlServer);
  const controlPort = await listen(controlServer, control.port, control.host);
  return {
    ports,
    controlPort,
    close: async () => {
      for (const server of servers) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}

if (import.meta.main) {
  await startFaultProxy(LISTENERS, { port: 18090, host: "0.0.0.0" });
  console.log("fault proxy: bff 18081 -> 18080, hydra 14446 -> 14445, kratos 14435 -> 14433 (count only), control 18090");
}
