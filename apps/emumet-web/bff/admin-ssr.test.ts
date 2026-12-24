// ============================================================
// 管理画面 (/admin) の SSR の状態 (bff/admin-ssr.ts)。述語 (実在する管理画面・Route になる path) は注入する。
// PureScript の解釈そのもの (isAdminPagePath・isKnownPath) は spago の試験 (SP-3・SP-9) が確かめる。
// ============================================================

import { describe, expect, test } from "bun:test";
import { EmumetApiError } from "./emumet/client.ts";
import { createMockRegistrationGate } from "./emumet/registration-gate-mock.ts";
import { EmumetInvalidResponseError, EmumetUnavailableError, type RegistrationGateClient } from "./emumet/registration-gate.ts";
import { isAdminArea, createSsrHandler, type AdminSsrState, type SsrCaller } from "./admin-ssr.ts";

// ---- 注入する述語 (PureScript の routeCodec の解釈の代わり。クエリは除く) ----

const PAGE_PATHS = ["/admin/registration", "/admin/webhook", "/%61dmin/registration"];
const KNOWN_PATHS = ["/", "/settings", "/login", ...PAGE_PATHS];
const pathOnly = (path: string): string => path.split("?")[0] ?? "";
const isAdminPagePath = (path: string): boolean => PAGE_PATHS.includes(pathOnly(path));
const isKnownPath = (path: string): boolean => KNOWN_PATHS.includes(pathOnly(path));

type Role = "ADMIN" | "MODERATOR";

type Counted = {
  readonly client: RegistrationGateClient;
  readonly calls: { viewer: number; gate: number };
};

/** roles を返す viewer と、overrideActive な gate (fixture) を返す client。呼び出しの回数を数える */
function countedClient(
  roles: readonly Role[],
  options: { viewer?: () => Promise<never>; gate?: () => Promise<never> } = {},
): Counted {
  const base = createMockRegistrationGate({ fixture: "override_unprotected" }).client;
  const calls = { viewer: 0, gate: 0 };
  const client: RegistrationGateClient = {
    ...base,
    getViewer: async () => {
      calls.viewer += 1;
      if (options.viewer) return options.viewer();
      return { accountId: "1", instanceRoles: [...roles] };
    },
    getRegistrationGate: async () => {
      calls.gate += 1;
      if (options.gate) return options.gate();
      return base.getRegistrationGate();
    },
  };
  return { client, calls };
}

type Harness = {
  readonly serve: (path: string) => Promise<{ status: number; headers: Headers; state: AdminSsrState | null; rendered: string }>;
  readonly callerCalls: () => number;
};

function harness(caller: SsrCaller | null): Harness {
  let callerCalls = 0;
  let lastState = "";
  const handler = createSsrHandler({
    renderPage: (path, adminState) => {
      lastState = adminState;
      return `<html data-path="${path}">${adminState}</html>`;
    },
    isAdminPagePath,
    isKnownPath,
    caller: () => {
      callerCalls += 1;
      return caller;
    },
  });
  return {
    serve: async (path) => {
      lastState = "";
      const url = new URL(`http://localhost${path}`);
      const response = await handler(new Request(url), url);
      return {
        status: response.status,
        headers: response.headers,
        state: lastState === "" ? null : (JSON.parse(lastState) as AdminSsrState),
        rendered: await response.text(),
      };
    },
    callerCalls: () => callerCalls,
  };
}

const ADMIN_USER = "admin@example.com";

describe("AS-1 isAdminArea: 先頭の segment を decode した値が admin", () => {
  const cases: ReadonlyArray<readonly [string, boolean]> = [
    ["/admin", true],
    ["/admin/", true],
    ["/admin/registration/x", true],
    ["/%61dmin/registration", true],
    ["/administrator", false],
    ["/Admin", false],
    ["//admin", false],
    ["/admin%2Fx", false],
    ["/%E0", false],
    ["/", false],
    ["", false],
  ];
  for (const [path, expected] of cases) {
    test(`${JSON.stringify(path)} は ${expected}`, () => {
      expect(isAdminArea(path)).toBe(expected);
    });
    test(`new URL() を通した ${JSON.stringify(path)} は ${expected}`, () => {
      if (path === "") return;
      expect(isAdminArea(new URL(`http://localhost${path}`).pathname)).toBe(expected);
    });
  }
});

describe("AS-2 範囲外では caller も Emumet も読まない", () => {
  for (const path of ["/", "/settings?x=1", "/visual-route-not-found", "/administrator", "/Admin", "/accounts/acc_01"]) {
    test(`${path}`, async () => {
      const { client, calls } = countedClient(["ADMIN"]);
      const h = harness({ username: ADMIN_USER, client });
      const result = await h.serve(path);
      expect(h.callerCalls()).toBe(0);
      expect(calls).toEqual({ viewer: 0, gate: 0 });
      expect(result.state).toBeNull();
      expect(result.status).toBe(isKnownPath(path) ? 200 : 404);
    });
  }
});

describe("AS-3 未ログイン", () => {
  for (const path of ["/admin/registration", "/admin", "/admin/registration/x"]) {
    test(`${path} は 404 で、username=null・isAdmin=false の空の状態`, async () => {
      const h = harness(null);
      const result = await h.serve(path);
      expect(result.status).toBe(404);
      expect(result.headers.get("Cache-Control")).toBe("no-store");
      expect(result.state).toEqual({ username: null, isAdmin: false, forbidden: false, gate: null });
    });
  }
});

describe("AS-4 access token の期限切れは username を保ち、Emumet を呼ばない", () => {
  test("実在する管理画面でも 404", async () => {
    const h = harness({ username: ADMIN_USER, client: null });
    const result = await h.serve("/admin/registration");
    expect(result.status).toBe(404);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(result.state).toEqual({ username: ADMIN_USER, isAdmin: false, forbidden: false, gate: null });
  });
});

describe("AS-5 roles が空か MODERATOR だけなら isAdmin=false で、gate は 0 回", () => {
  for (const roles of [[], ["MODERATOR"]] as const) {
    test(`roles=${JSON.stringify(roles)}`, async () => {
      const { client, calls } = countedClient(roles);
      const result = await harness({ username: "m", client }).serve("/admin/registration");
      expect(result.status).toBe(404);
      expect(result.state).toEqual({ username: "m", isAdmin: false, forbidden: false, gate: null });
      expect(calls).toEqual({ viewer: 1, gate: 0 });
    });
  }
});

describe("AS-6 ADMIN は述語が真のときだけ gate を取る", () => {
  for (const path of ["/admin/registration", "/%61dmin/registration", "/admin/webhook?x=1"]) {
    test(`${path} は 200 で gate (強制開放の警告帯に要る値) を渡す`, async () => {
      const { client, calls } = countedClient(["ADMIN"]);
      const result = await harness({ username: ADMIN_USER, client }).serve(path);
      expect(result.status).toBe(200);
      expect(result.headers.get("Cache-Control")).toBe("no-store");
      expect(result.state?.isAdmin).toBe(true);
      expect(result.state?.gate?.overrideActive).toBe(true);
      expect(calls).toEqual({ viewer: 1, gate: 1 });
    });
  }
  for (const path of ["/admin", "/admin/", "/admin/registration/x", "/admin/other"]) {
    test(`${path} は 404 で gate は 0 回 (ADMIN なら nav は管理者用のまま)`, async () => {
      const { client, calls } = countedClient(["ADMIN"]);
      const result = await harness({ username: ADMIN_USER, client }).serve(path);
      expect(result.status).toBe(404);
      expect(result.headers.get("Cache-Control")).toBe("no-store");
      expect(result.state).toEqual({ username: ADMIN_USER, isAdmin: true, forbidden: false, gate: null });
      expect(calls).toEqual({ viewer: 1, gate: 0 });
    });
  }
});

describe("AS-7 viewer の失敗はどれも isAdmin=false (404)", () => {
  const failures: ReadonlyArray<readonly [string, () => Promise<never>]> = [
    ["401", async () => Promise.reject(new EmumetApiError(401, ""))],
    ["403", async () => Promise.reject(new EmumetApiError(403, ""))],
    ["503", async () => Promise.reject(new EmumetApiError(503, "down"))],
    ["EmumetUnavailableError (時間切れ・接続失敗)", async () => Promise.reject(new EmumetUnavailableError("timeout"))],
    ["契約違反", async () => Promise.reject(new EmumetInvalidResponseError("bad body"))],
  ];
  for (const [label, viewer] of failures) {
    test(label, async () => {
      const { client, calls } = countedClient(["ADMIN"], { viewer });
      const result = await harness({ username: ADMIN_USER, client }).serve("/admin/registration");
      expect(result.status).toBe(404);
      expect(result.state).toEqual({ username: ADMIN_USER, isAdmin: false, forbidden: false, gate: null });
      expect(calls).toEqual({ viewer: 1, gate: 0 });
    });
  }
});

describe("AS-8 gate の失敗", () => {
  test("403 は forbidden=true で 404", async () => {
    const { client } = countedClient(["ADMIN"], { gate: async () => Promise.reject(new EmumetApiError(403, "")) });
    const result = await harness({ username: ADMIN_USER, client }).serve("/admin/registration");
    expect(result.status).toBe(404);
    expect(result.state).toEqual({ username: ADMIN_USER, isAdmin: false, forbidden: true, gate: null });
  });

  test("401 は isAdmin=false で 404", async () => {
    const { client } = countedClient(["ADMIN"], { gate: async () => Promise.reject(new EmumetApiError(401, "")) });
    const result = await harness({ username: ADMIN_USER, client }).serve("/admin/registration");
    expect(result.status).toBe(404);
    expect(result.state).toEqual({ username: ADMIN_USER, isAdmin: false, forbidden: false, gate: null });
  });

  test("503 は isAdmin=true で gate は null (枠だけの 200)", async () => {
    const { client } = countedClient(["ADMIN"], { gate: async () => Promise.reject(new EmumetApiError(503, "down")) });
    const result = await harness({ username: ADMIN_USER, client }).serve("/admin/registration");
    expect(result.status).toBe(200);
    expect(result.state).toEqual({ username: ADMIN_USER, isAdmin: true, forbidden: false, gate: null });
  });
});
