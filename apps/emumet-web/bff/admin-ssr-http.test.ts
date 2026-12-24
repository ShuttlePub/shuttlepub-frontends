// ============================================================
// 管理画面 (/admin) の SSR の HTTP 応答と時間の上限 (bff/admin-ssr.ts。F0-8)
//
// index.ts と同じ既定の Bun.serve (idleTimeout は既定の 10 秒) に createSsrHandler を載せ、上流の Emumet は応答を返す偽の HTTP サーバ。
// client は本番と同じ createAdminSsrClient (時間の上限 ADMIN_SSR_UPSTREAM_TIMEOUT_MS)、描画 (renderPage) と述語は注入する。
// 上流が止まったとき、既存の timeout signal だけで応答が 10 秒より前に届くこと (本文の読み取りを含む) を確かめる。
// ============================================================

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { REGISTRATION_GATE_FIXTURES } from "./emumet/registration-gate-fixtures.ts";
import { ADMIN_SSR_UPSTREAM_TIMEOUT_MS, createAdminSsrClient, createSsrHandler } from "./admin-ssr.ts";

const BUN_DEFAULT_IDLE_TIMEOUT_MS = 10_000;
const GATE_PATH = "/api/v1/admin/registration-gate";
const ME_PATH = "/api/v1/me";

type UpstreamBehavior = "json" | "no-header" | "stalled-body";
type UpstreamPlan = { me: UpstreamBehavior; meRoles: readonly string[]; gate: UpstreamBehavior; gateStatus: number };

const encoder = new TextEncoder();

/** ヘッダーと本文の先頭だけを返し、本文を閉じない応答 (本文の読み取りが止まる) */
function stalledBody(status: number): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"partial":'));
    },
  });
  return new Response(body, { status, headers: { "Content-Type": "application/json" } });
}

function startUpstream(plan: () => UpstreamPlan) {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      requests.push(path);
      const current = plan();
      if (path === ME_PATH) {
        if (current.me === "no-header") return new Promise<Response>(() => {});
        if (current.me === "stalled-body") return stalledBody(200);
        return Response.json({ account_id: "1", instance_roles: current.meRoles });
      }
      if (path === GATE_PATH) {
        if (current.gate === "no-header") return new Promise<Response>(() => {});
        if (current.gate === "stalled-body") return stalledBody(current.gateStatus);
        if (current.gateStatus !== 200) return new Response("", { status: current.gateStatus });
        return Response.json(REGISTRATION_GATE_FIXTURES.override_unprotected);
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, requests };
}

// ---- 注入する述語 (PureScript の routeCodec の解釈の代わり。クエリは除く) ----

const PAGE_PATHS = ["/admin/registration", "/admin/webhook", "/%61dmin/registration"];
const KNOWN_PATHS = ["/", "/settings", "/login", "/accounts/acc_01", ...PAGE_PATHS];
const pathOnly = (path: string): string => path.split("?")[0] ?? "";
const isAdminPagePath = (path: string): boolean => PAGE_PATHS.includes(pathOnly(path));
const isKnownPath = (path: string): boolean => KNOWN_PATHS.includes(pathOnly(path));

type Person = "none" | "admin" | "moderator" | "member";

const defaultPlan = (): UpstreamPlan => ({ me: "json", meRoles: [], gate: "json", gateStatus: 200 });
let plan: UpstreamPlan = defaultPlan();
const upstream = startUpstream(() => plan);
const upstreamUrl = `http://localhost:${upstream.server.port}`;

let callerCalls = 0;
const handler = createSsrHandler({
  renderPage: (path, adminState) => `<html data-path="${path}">${adminState}</html>`,
  isAdminPagePath,
  isKnownPath,
  caller: (req) => {
    callerCalls += 1;
    const person = (req.headers.get("x-person") ?? "none") as Person;
    if (person === "none") return null;
    return { username: `${person}@example.com`, client: createAdminSsrClient(upstreamUrl, "test-token") };
  },
});

// index.ts と同じく Bun.serve の設定 (idleTimeout) は既定のまま
const ssr = Bun.serve({ port: 0, fetch: (req) => handler(req, new URL(req.url)) });
const ssrUrl = `http://localhost:${ssr.port}`;

afterAll(() => {
  ssr.stop(true);
  upstream.server.stop(true);
});

function reset(next: Partial<UpstreamPlan> = {}): void {
  plan = { ...defaultPlan(), ...next };
  upstream.requests.length = 0;
  callerCalls = 0;
}

async function get(path: string, person: Person): Promise<{ status: number; cacheControl: string | null; elapsedMs: number; body: string }> {
  const started = performance.now();
  // path をそのまま送る (%61 などを URL の正規化で変えない)
  const response = await fetch(`${ssrUrl}${path}`, { headers: { "x-person": person } });
  const body = await response.text();
  return { status: response.status, cacheControl: response.headers.get("Cache-Control"), elapsedMs: performance.now() - started, body };
}

function gateRequests(): number {
  return upstream.requests.filter((path) => path === GATE_PATH).length;
}

describe("HT-1 状態と gate の取得", () => {
  test("未ログイン・admin でない人・moderator の管理画面は 404 で no-store", async () => {
    reset({ meRoles: [] });
    expect((await get("/admin/registration", "none")).status).toBe(404);
    expect((await get("/admin/registration", "member")).status).toBe(404);
    reset({ meRoles: ["moderator"] });
    const moderator = await get("/admin/registration", "moderator");
    expect(moderator.status).toBe(404);
    expect(moderator.cacheControl).toBe("no-store");
    expect(gateRequests()).toBe(0);
    reset({ meRoles: [] });
    const none = await get("/admin/webhook", "none");
    expect(none.cacheControl).toBe("no-store");
    expect(upstream.requests).toEqual([]);
  });

  test("admin の /admin/registration・/%61dmin/registration は 200 で gate を要求する", async () => {
    for (const path of ["/admin/registration", "/%61dmin/registration"]) {
      reset({ meRoles: ["admin"] });
      const result = await get(path, "admin");
      expect(result.status).toBe(200);
      expect(result.cacheControl).toBe("no-store");
      expect(result.body).toContain('"overrideActive":true');
      expect(upstream.requests).toEqual([ME_PATH, GATE_PATH]);
    }
  });

  test("admin の /admin/registration/x・/admin は 404 で gate は 0 件 (認可済みの 404 も no-store)", async () => {
    for (const path of ["/admin/registration/x", "/admin"]) {
      reset({ meRoles: ["admin"] });
      const result = await get(path, "admin");
      expect(result.status).toBe(404);
      expect(result.cacheControl).toBe("no-store");
      expect(gateRequests()).toBe(0);
    }
  });

  test("範囲外の / は 200 で、no-store も上流への要求もない", async () => {
    reset();
    const result = await get("/", "admin");
    expect(result.status).toBe(200);
    expect(result.cacheControl).toBeNull();
    expect(upstream.requests).toEqual([]);
    expect(callerCalls).toBe(0);
  });
});

describe("HT-2 /me が応答しないとき (a: ヘッダーを返さない、b: ヘッダーの後で本文が止まる)", () => {
  for (const [label, me] of [
    ["a ヘッダーを返さない", "no-header"],
    ["b ヘッダーの後で本文が止まる (本文の読み取りが既存の signal で終わる)", "stalled-body"],
  ] as const) {
    test(
      `${label}: 404 が 3 秒以上 10 秒未満で返る`,
      async () => {
        reset({ me });
        const result = await get("/admin/registration", "admin");
        expect(result.status).toBe(404);
        expect(result.elapsedMs).toBeGreaterThanOrEqual(ADMIN_SSR_UPSTREAM_TIMEOUT_MS - 100);
        expect(result.elapsedMs).toBeLessThan(BUN_DEFAULT_IDLE_TIMEOUT_MS);
        expect(gateRequests()).toBe(0);
      },
      15_000,
    );
  }
});

describe("HT-3 admin で gate が応答しない・本文が止まるとき", () => {
  test(
    "gate がヘッダーを返さない: 枠だけの 200 が 10 秒未満で返る",
    async () => {
      reset({ meRoles: ["admin"], gate: "no-header" });
      const result = await get("/admin/registration", "admin");
      expect(result.status).toBe(200);
      expect(result.elapsedMs).toBeGreaterThanOrEqual(ADMIN_SSR_UPSTREAM_TIMEOUT_MS - 100);
      expect(result.elapsedMs).toBeLessThan(BUN_DEFAULT_IDLE_TIMEOUT_MS);
      expect(result.body).toContain('"gate":null');
    },
    15_000,
  );

  for (const status of [401, 403]) {
    test(
      `gate が ${status} のヘッダーの後で本文を止めても、safeText が signal で終わり 404 が 10 秒未満で返る`,
      async () => {
        reset({ meRoles: ["admin"], gate: "stalled-body", gateStatus: status });
        const result = await get("/admin/registration", "admin");
        expect(result.status).toBe(404);
        expect(result.elapsedMs).toBeLessThan(BUN_DEFAULT_IDLE_TIMEOUT_MS);
        expect(result.body).toContain(status === 403 ? '"forbidden":true' : '"forbidden":false');
      },
      15_000,
    );
  }
});

describe("HT-4 直列の合計は Bun.serve の idleTimeout の既定値より短い", () => {
  test("2 * ADMIN_SSR_UPSTREAM_TIMEOUT_MS + 1_000 < 10_000", () => {
    expect(2 * ADMIN_SSR_UPSTREAM_TIMEOUT_MS + 1_000).toBeLessThan(BUN_DEFAULT_IDLE_TIMEOUT_MS);
  });

  test("index.ts は Bun.serve の idleTimeout を設定しない (既定のまま)", () => {
    expect(readFileSync(new URL("../index.ts", import.meta.url), "utf8")).not.toContain("idleTimeout");
  });
});

describe("HT-5 範囲外: Route にならない URL だけが 404 で、session・Emumet を読まず Cache-Control も付けない", () => {
  for (const person of ["none", "member", "admin"] as const) {
    test(`${person}: /visual-route-not-found・/settings/ は 404、/・/settings?x=1・/accounts/acc_01 は 200`, async () => {
      reset({ meRoles: person === "admin" ? ["admin"] : [] });
      for (const [path, status] of [
        ["/visual-route-not-found", 404],
        ["/settings/", 404],
        ["/", 200],
        ["/settings?x=1", 200],
        ["/accounts/acc_01", 200],
      ] as const) {
        const result = await get(path, person);
        expect([path, result.status]).toEqual([path, status]);
        expect(result.cacheControl).toBeNull();
      }
      expect(callerCalls).toBe(0);
      expect(upstream.requests).toEqual([]);
    });
  }
});
