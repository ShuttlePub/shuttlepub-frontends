// Fault-injecting reverse proxy for the real E2E (test infrastructure only).
//
//   bff   :18081 -> Emumet     :18080   (the BFF's EMUMET_API_URL)
//   hydra :14446 -> Hydra admin :14445  (Emumet's HYDRA_ADMIN_URL)
//
// A rule matches (listener, method, path) and fires `times` times:
//   drop-response  forwards the request, then closes the connection without answering
//                  (the response is lost although the upstream did its work)
//   reset          closes the connection without forwarding (the upstream is unreachable)
// Control API on :18090: POST /rules (JSON rule), DELETE /rules, GET /log, DELETE /log.
//
// Every log entry also carries what the tests compare: `code` (the `code` of a problem+json answer, null otherwise) and
// `requestDigest` (SHA-256 of the request body, null for an empty body). A resent submission has the same digest; a new one does not.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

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

const rules: Rule[] = [];
const log: Entry[] = [];

const LISTENERS = [
  { name: "bff", port: 18081, target: "http://127.0.0.1:18080" },
  { name: "hydra", port: 14446, target: "http://127.0.0.1:14445" },
] as const;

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

function take(listener: string, method: string, path: string): Rule | null {
  const rule = rules.find((candidate) => candidate.listener === listener && candidate.method === method && candidate.path === path && candidate.times > 0);
  if (rule === undefined) return null;
  rule.times -= 1;
  return rule;
}

async function handle(listener: (typeof LISTENERS)[number], request: IncomingMessage, response: ServerResponse): Promise<void> {
  const method = request.method ?? "GET";
  const url = request.url ?? "/";
  const path = url.split("?")[0] ?? url;
  const payload = await body(request);
  const requestDigest = digestOf(payload);
  const rule = take(listener.name, method, path);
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
    console.log(`${listener.name} ${method} ${path} ${upstream.status}${upstream.status >= 400 ? ` ${data.toString("utf8", 0, 400)}` : ""}`);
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

for (const listener of LISTENERS) {
  createServer((request, response) => void handle(listener, request, response)).listen(listener.port, "127.0.0.1");
}

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const send = (status: number, value?: unknown): void => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(value === undefined ? undefined : JSON.stringify(value));
  };
  if (url.pathname === "/rules" && request.method === "POST") {
    const rule = JSON.parse((await body(request)).toString("utf8")) as Rule;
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
}).listen(18090, "127.0.0.1");

console.log("fault proxy: bff 18081 -> 18080, hydra 14446 -> 14445, control 18090");
