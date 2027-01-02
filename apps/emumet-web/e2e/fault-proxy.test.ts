// FB-7: the fault proxy classifies each request by (listener, method, path), applies a rule `times` times and keeps the log
// the specs count. Run by CI as `bun test e2e/fault-proxy.test.ts` (no docker).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { startFaultProxy, type FaultProxy } from "./fault-proxy.ts";

const received: string[] = [];
let upstream: ReturnType<typeof Bun.serve>;
let proxy: FaultProxy;

beforeAll(async () => {
  upstream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      received.push(`${request.method} ${url.pathname}${url.search} ${await request.text()}`);
      if (url.pathname === "/problem") return Response.json({ code: "switch_ticket_invalid" }, { status: 409 });
      const headers = new Headers({ "Content-Type": "text/plain" });
      headers.append("Set-Cookie", "a=1; Path=/");
      headers.append("Set-Cookie", "b=2; Path=/");
      return new Response("upstream", { headers });
    },
  });
  const target = `http://127.0.0.1:${upstream.port}`;
  proxy = await startFaultProxy([{ name: "bff", port: 0, target }, { name: "hydra", port: 0, target }, { name: "kratos", port: 0, target, countOnly: true }], { port: 0, host: "127.0.0.1" });
});

afterAll(async () => {
  await proxy.close();
  upstream.stop(true);
});

const control = (path: string, init?: RequestInit): Promise<Response> => fetch(`http://127.0.0.1:${proxy.controlPort}${path}`, init);
const via = (listener: "bff" | "hydra" | "kratos", path: string, init?: RequestInit): Promise<Response> => fetch(`http://127.0.0.1:${proxy.ports[listener]}${path}`, init);
const log = async (): Promise<Array<Record<string, unknown>>> => (await (await control("/log")).json()) as Array<Record<string, unknown>>;
const addRule = (rule: Record<string, unknown>): Promise<Response> => control("/rules", { method: "POST", body: JSON.stringify(rule) });

beforeEach(async () => {
  received.length = 0;
  await control("/rules", { method: "DELETE" });
  await control("/log", { method: "DELETE" });
});

describe("fault proxy (FB-7)", () => {
  test("forwards with the query, the body and every Set-Cookie; logs the path without the query", async () => {
    const response = await via("bff", "/oauth2/consent?consent_challenge=x", { method: "POST", body: "payload" });
    expect(await response.text()).toBe("upstream");
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(received).toEqual(["POST /oauth2/consent?consent_challenge=x payload"]);
    expect(await log()).toEqual([
      { listener: "bff", method: "POST", path: "/oauth2/consent", status: 200, outcome: "forwarded", code: null, requestDigest: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
  });

  test("the code of a problem document and the digest of an identical resend", async () => {
    await via("hydra", "/problem", { method: "PUT", body: "same" });
    await via("hydra", "/problem", { method: "PUT", body: "same" });
    await via("hydra", "/problem", { method: "PUT", body: "other" });
    const entries = await log();
    expect(entries.map((entry) => [entry.listener, entry.status, entry.code])).toEqual(Array(3).fill(["hydra", 409, "switch_ticket_invalid"]));
    expect(entries[0]!.requestDigest).toBe(entries[1]!.requestDigest);
    expect(entries[2]!.requestDigest).not.toBe(entries[0]!.requestDigest);
  });

  test("reset closes without forwarding, only for the matching listener, method and path, `times` times", async () => {
    await addRule({ listener: "bff", method: "POST", path: "/x", action: "reset", times: 1 });
    await (await via("hydra", "/x", { method: "POST" })).text();
    await (await via("bff", "/x")).text();
    await (await via("bff", "/y", { method: "POST" })).text();
    await expect(via("bff", "/x", { method: "POST" })).rejects.toThrow();
    await (await via("bff", "/x", { method: "POST" })).text();
    expect(received.map((line) => line.trim())).toEqual(["POST /x", "GET /x", "POST /y", "POST /x"]);
    expect((await log()).map((entry) => `${entry.listener} ${entry.method} ${entry.path} ${entry.outcome}`)).toEqual([
      "hydra POST /x forwarded",
      "bff GET /x forwarded",
      "bff POST /y forwarded",
      "bff POST /x reset",
      "bff POST /x forwarded",
    ]);
  });

  test("the count only listener forwards the cookies and logs each submission, takes no rule, and starts from 0 again", async () => {
    expect((await addRule({ listener: "kratos", method: "POST", path: "/self-service/login", action: "reset", times: 1 })).status).toBe(400);
    const response = await via("kratos", "/self-service/login?flow=f", { method: "POST", body: "passkey" });
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(received).toEqual(["POST /self-service/login?flow=f passkey"]);
    expect((await log()).map((entry) => `${entry.listener} ${entry.method} ${entry.path}`)).toEqual(["kratos POST /self-service/login"]);
    await control("/log", { method: "DELETE" });
    expect(await log()).toEqual([]);
  });

  test("drop-response forwards, then closes without answering", async () => {
    await addRule({ listener: "bff", method: "POST", path: "/x", action: "drop-response", times: 1 });
    await expect(via("bff", "/x", { method: "POST", body: "work" })).rejects.toThrow();
    expect(received).toEqual(["POST /x work"]);
    expect((await log()).map((entry) => `${entry.outcome}:${entry.status}`)).toEqual(["response-dropped:200"]);
  });
});
