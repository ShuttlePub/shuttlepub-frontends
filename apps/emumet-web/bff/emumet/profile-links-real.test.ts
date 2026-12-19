// ============================================================
// RealProfileLinksClient の契約テスト (global fetch stub)
//  (a) 一覧・PATCH・DELETE の method / path / body と、camelCase への変換 (X-Organization-Id は送らない)
//  (b) problem+json の code と status の写像 (403 / 404 / 409 / 422 / 503 / ネットワーク断 / 401 / 500)
//  (c) 契約に反する 2xx (語彙外・欠落・型違い・不整合・DELETE の 200) は成功にしない
//  (d) 送受信 fixture は固定した OpenAPI (pin 済みの Emumet U5) に適合する
// ============================================================

import { afterEach, describe, expect, test } from "bun:test";
import { createRealEmumetClient } from "./real.ts";
import { EmumetApiError, type EmumetClient } from "./client.ts";
import { EmumetLinkRejectedError, type ProfileLinkRejection } from "./profile-links.ts";
import { createRealProfileLinksClient, PROFILE_LINKS_TIMEOUT_MS, PROFILE_LINKS_UNLINK_TIMEOUT_MS } from "./profile-links-real.ts";
import { EmumetInvalidResponseError, EmumetUnavailableError } from "./registration-gate.ts";
import { violationsForResponse, violationsForSchema } from "../openapi/contract.ts";
import { jsonResponse, stubFetch } from "../test-utils.ts";

const BASE = "http://emumet.test";
const LINKS = `${BASE}/api/v1/profiles/prof_01/links`;

function makeClient(): EmumetClient {
  return createRealEmumetClient({ baseUrl: BASE }, "tok");
}

const wireLink = {
  id: "link_01",
  status: "active",
  unlink_reason: null,
  client_id: "client_booskiff",
  service_name: "Booskiff",
  official: true,
  origin: "https://booskiff.example",
  connect_url: "https://booskiff.example/connect",
  linked_at: "2026-11-02T09:00:00Z",
  unlinked_at: null,
  permissions: { sign: true, receive: true, receive_private: true, collection: true },
  private_requested: true,
  relink_available: false,
  generation: 1,
  actor: "acc_01",
};

const wireList = {
  viewer: { can_manage: true, org_role: null, org_name: null },
  collection: { link_id: "link_01", origin: "https://booskiff.example" },
  items: [wireLink],
};

const originalFetch = globalThis.fetch;
afterEach(() => {
  Object.assign(globalThis, { fetch: originalFetch });
});

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ type: "about:blank", title: code, status, code }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

describe("(a) 要求と変換", () => {
  test("一覧: GET /api/v1/profiles/{id}/links に Bearer だけを付け、organization context は送らない", async () => {
    const { calls } = stubFetch(() => jsonResponse(200, wireList));
    const result = await makeClient().listProfileLinks("prof_01");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toBe(LINKS);
    expect(calls[0]?.headers).toEqual({ Authorization: "Bearer tok" });
    expect(result).toEqual({
      viewer: { canManage: true, orgRole: null, orgName: null },
      collection: { linkId: "link_01", origin: "https://booskiff.example" },
      items: [
        {
          id: "link_01",
          status: "ACTIVE",
          unlinkReason: null,
          clientId: "client_booskiff",
          serviceName: "Booskiff",
          official: true,
          origin: "https://booskiff.example",
          connectUrl: "https://booskiff.example/connect",
          linkedAt: "2026-11-02T09:00:00Z",
          unlinkedAt: null,
          permissions: { sign: true, receive: true, receivePrivate: true, collection: true },
          privateRequested: true,
          relinkAvailable: false,
        },
      ],
    });
  });

  test("一覧: 停止・解除済み・組織の role・保持者なし・snapshot の無い旧い行", async () => {
    stubFetch(() =>
      jsonResponse(200, {
        viewer: { can_manage: false, org_role: "member", org_name: "ShuttlePub Team" },
        collection: null,
        items: [
          { ...wireLink, id: "l2", status: "stopped", unlink_reason: "operator", unlinked_at: "2026-11-30T03:15:00Z" },
          { ...wireLink, id: "l3", status: "unlinked", unlink_reason: "account_deactivated", unlinked_at: "2026-12-01T00:00:00Z", client_id: null, service_name: null, official: false, connect_url: null },
          { ...wireLink, id: "l4", status: "unlinked", unlink_reason: "owner", unlinked_at: "2026-12-02T00:00:00Z", relink_available: true },
        ],
      }),
    );
    const result = await makeClient().listProfileLinks("prof_01");
    expect(result.viewer).toEqual({ canManage: false, orgRole: "MEMBER", orgName: "ShuttlePub Team" });
    expect(result.collection).toBeNull();
    expect(result.items.map((l) => [l.status, l.unlinkReason, l.relinkAvailable])).toEqual([
      ["STOPPED", "OPERATOR", false],
      ["UNLINKED", "ACCOUNT_DEACTIVATED", false],
      ["UNLINKED", "OWNER", true],
    ]);
    expect(result.items[1]).toMatchObject({ clientId: null, serviceName: null, official: false, connectUrl: null });
  });

  test("一覧: 組織の admin の viewer は組織名を orgName で返す (空白入りの名前もそのまま)", async () => {
    stubFetch(() => jsonResponse(200, { viewer: { can_manage: true, org_role: "admin", org_name: "ShuttlePub Team" }, collection: null, items: [] }));
    const result = await makeClient().listProfileLinks("prof_01");
    expect(result.viewer).toEqual({ canManage: true, orgRole: "ADMIN", orgName: "ShuttlePub Team" });
  });

  test("一覧: collection・オプション項目の省略は null", async () => {
    const { client_id: _c, service_name: _s, connect_url: _u, unlinked_at: _a, unlink_reason: _r, ...bare } = wireLink;
    stubFetch(() => jsonResponse(200, { viewer: { can_manage: true }, items: [bare] }));
    const result = await makeClient().listProfileLinks("prof_01");
    expect(result.viewer.orgRole).toBeNull();
    expect(result.viewer.orgName).toBeNull();
    expect(result.collection).toBeNull();
    expect(result.items[0]).toMatchObject({ clientId: null, serviceName: null, connectUrl: null, unlinkedAt: null, unlinkReason: null });
  });

  test("Profile ID と link ID は URL エンコードする", async () => {
    const { calls } = stubFetch(() => new Response(null, { status: 204 }));
    await makeClient().unlinkProfileLink("a/b", "c d");
    expect(calls[0]?.url).toBe(`${BASE}/api/v1/profiles/a%2Fb/links/c%20d`);
  });

  test("PATCH: {receive_private} だけを送り、変更後の 1 行を返す", async () => {
    const { calls } = stubFetch(() => jsonResponse(200, { ...wireLink, permissions: { ...wireLink.permissions, receive_private: false } }));
    const link = await makeClient().setProfileLinkPrivate("prof_01", "link_01", false);
    expect(calls[0]?.method).toBe("PATCH");
    expect(calls[0]?.url).toBe(`${LINKS}/link_01`);
    expect(JSON.parse(calls[0]?.body ?? "null")).toEqual({ receive_private: false });
    expect(calls[0]?.headers["Content-Type"]).toBe("application/json");
    expect(link.permissions.receivePrivate).toBe(false);
  });

  test("DELETE: 204 で解決する", async () => {
    const { calls } = stubFetch(() => new Response(null, { status: 204 }));
    await expect(makeClient().unlinkProfileLink("prof_01", "link_01")).resolves.toBeUndefined();
    expect(calls[0]?.method).toBe("DELETE");
    expect(calls[0]?.url).toBe(`${LINKS}/link_01`);
    expect(calls[0]?.body).toBeUndefined();
  });
});

describe("(b) エラーの写像", () => {
  const cases: ReadonlyArray<readonly [string, number, string, ProfileLinkRejection]> = [
    ["403 not_permitted", 403, "not_permitted", "FORBIDDEN"],
    ["404 not_found", 404, "not_found", "NOT_FOUND"],
    ["409 link_already_unlinked", 409, "link_already_unlinked", "LINK_ALREADY_UNLINKED"],
    ["422 private_not_requested", 422, "private_not_requested", "PRIVATE_NOT_REQUESTED"],
  ];

  for (const [label, status, code, expected] of cases) {
    test(`${label} → ${expected} (PATCH・DELETE・一覧のどれでも)`, async () => {
      stubFetch(() => problem(status, code));
      for (const call of [
        () => makeClient().setProfileLinkPrivate("prof_01", "link_01", true),
        () => makeClient().unlinkProfileLink("prof_01", "link_01"),
        () => makeClient().listProfileLinks("prof_01"),
      ]) {
        const error = await rejection(call());
        expect(error).toBeInstanceOf(EmumetLinkRejectedError);
        expect((error as EmumetLinkRejectedError).rejection).toBe(expected);
      }
    });
  }

  test("code が読めない本文でも、403 / 404 / 409 / 422 は status で判別する", async () => {
    for (const [status, expected] of [[403, "FORBIDDEN"], [404, "NOT_FOUND"], [409, "LINK_ALREADY_UNLINKED"], [422, "PRIVATE_NOT_REQUESTED"]] as const) {
      stubFetch(() => new Response("nope", { status }));
      const error = await rejection(makeClient().unlinkProfileLink("prof_01", "link_01"));
      expect((error as EmumetLinkRejectedError).rejection).toBe(expected);
    }
  });

  test("503 は code の有無に関わらず一時障害 (EmumetUnavailableError)。Retry-After は別扱いにしない", async () => {
    stubFetch(() => new Response(JSON.stringify({ code: "temporarily_unavailable" }), { status: 503, headers: { "Retry-After": "1" } }));
    expect(await rejection(makeClient().setProfileLinkPrivate("prof_01", "link_01", true))).toBeInstanceOf(EmumetUnavailableError);
    stubFetch(() => new Response("", { status: 503 }));
    expect(await rejection(makeClient().unlinkProfileLink("prof_01", "link_01"))).toBeInstanceOf(EmumetUnavailableError);
  });

  test("ネットワーク断・時間切れ・fetch の例外は一時障害 (成功にしない)", async () => {
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    for (const call of [
      () => makeClient().listProfileLinks("prof_01"),
      () => makeClient().setProfileLinkPrivate("prof_01", "link_01", false),
      () => makeClient().unlinkProfileLink("prof_01", "link_01"),
    ]) {
      expect(await rejection(call())).toBeInstanceOf(EmumetUnavailableError);
    }
  });

  test("要求には時間切れの上限が付く (AbortSignal)", async () => {
    let signal: AbortSignal | null | undefined;
    const stub = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      signal = init?.signal;
      return Promise.resolve(jsonResponse(200, wireList));
    };
    Object.assign(globalThis, { fetch: stub });
    await makeClient().listProfileLinks("prof_01");
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  test("解除 (DELETE) の上限は Emumet の Hydra 待ち (10 秒) より長く、一覧・非公開の切り替えは通常の上限", async () => {
    const seen: Array<readonly [string, number | undefined]> = [];
    const client = createRealProfileLinksClient({
      request(method, _path, _body, timeoutMs) {
        seen.push([method, timeoutMs]);
        if (method === "GET") return Promise.resolve(jsonResponse(200, wireList));
        if (method === "PATCH") return Promise.resolve(jsonResponse(200, wireLink));
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    });
    await client.listProfileLinks("prof_01");
    await client.setProfileLinkPrivate("prof_01", "link_01", false);
    await client.unlinkProfileLink("prof_01", "link_01");
    expect(seen).toEqual([
      ["GET", PROFILE_LINKS_TIMEOUT_MS],
      ["PATCH", PROFILE_LINKS_TIMEOUT_MS],
      ["DELETE", PROFILE_LINKS_UNLINK_TIMEOUT_MS],
    ]);
    expect(PROFILE_LINKS_UNLINK_TIMEOUT_MS).toBeGreaterThan(10_000);
  });

  test("本文の受信が途中で切れたら一時障害 (契約違反にしない)", async () => {
    const interrupted = () =>
      new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError("terminated")) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    stubFetch(interrupted);
    expect(await rejection(makeClient().listProfileLinks("prof_01"))).toBeInstanceOf(EmumetUnavailableError);
    stubFetch(interrupted);
    expect(await rejection(makeClient().setProfileLinkPrivate("prof_01", "link_01", true))).toBeInstanceOf(EmumetUnavailableError);
  });

  test("401 と、未定義の code・500 は EmumetApiError (status を保持)。成功にしない", async () => {
    stubFetch(() => new Response("", { status: 401 }));
    const unauthenticated = await rejection(makeClient().listProfileLinks("prof_01"));
    expect(unauthenticated).toBeInstanceOf(EmumetApiError);
    expect((unauthenticated as EmumetApiError).status).toBe(401);
    stubFetch(() => problem(500, "something_else"));
    const server = await rejection(makeClient().unlinkProfileLink("prof_01", "link_01"));
    expect(server).toBeInstanceOf(EmumetApiError);
    expect((server as EmumetApiError).status).toBe(500);
    stubFetch(() => problem(400, "invalid_request"));
    expect(await rejection(makeClient().setProfileLinkPrivate("prof_01", "link_01", true))).toBeInstanceOf(EmumetApiError);
  });
});

describe("(c) 契約に反する応答は成功にしない", () => {
  const broken: ReadonlyArray<readonly [string, unknown]> = [
    ["本文が配列", []],
    ["viewer が無い", { items: [] }],
    ["items が配列でない", { viewer: { can_manage: true }, items: {} }],
    ["can_manage が真偽値でない", { viewer: { can_manage: "yes" }, items: [] }],
    ["org_role が語彙外", { viewer: { can_manage: true, org_role: "boss" }, items: [] }],
    // 組織名と role の不整合・空文字・型違反。can_manage など他の必須項目は正常値にして、org_name の検査だけで落ちることを確かめる
    ["org_role が member で org_name が null", { viewer: { can_manage: false, org_role: "member", org_name: null }, items: [] }],
    ["org_role が admin で org_name が省略", { viewer: { can_manage: true, org_role: "admin" }, items: [] }],
    ["org_role が admin で org_name が空文字", { viewer: { can_manage: true, org_role: "admin", org_name: "" }, items: [] }],
    ["org_role が null で org_name がある", { viewer: { can_manage: true, org_role: null, org_name: "X" }, items: [] }],
    ["org_role が省略で org_name がある", { viewer: { can_manage: true, org_name: "X" }, items: [] }],
    ["org_name が文字列でない (org_role あり)", { viewer: { can_manage: true, org_role: "admin", org_name: 5 }, items: [] }],
    ["org_name が文字列でない (org_role なし)", { viewer: { can_manage: true, org_role: null, org_name: false }, items: [] }],
    ["status が語彙外", { viewer: { can_manage: true }, items: [{ ...wireLink, status: "paused" }] }],
    ["unlink_reason が語彙外", { viewer: { can_manage: true }, items: [{ ...wireLink, status: "unlinked", unlink_reason: "admin" }] }],
    ["連携中なのに理由がある", { viewer: { can_manage: true }, items: [{ ...wireLink, unlink_reason: "owner" }] }],
    ["解除済みなのに理由が無い", { viewer: { can_manage: true }, items: [{ ...wireLink, status: "unlinked" }] }],
    ["permissions の欠落", { viewer: { can_manage: true }, items: [{ ...wireLink, permissions: { sign: true } }] }],
    ["relink_available が欠落", { viewer: { can_manage: true }, items: [{ ...wireLink, relink_available: undefined }] }],
    ["official が型違い", { viewer: { can_manage: true }, items: [{ ...wireLink, official: "true" }] }],
    ["collection が型違い", { viewer: { can_manage: true }, collection: "link_01", items: [] }],
  ];

  for (const [label, body] of broken) {
    test(`一覧: ${label}`, async () => {
      stubFetch(() => jsonResponse(200, body));
      expect(await rejection(makeClient().listProfileLinks("prof_01"))).toBeInstanceOf(EmumetInvalidResponseError);
    });
  }

  test("PATCH の 200 が行でない・語彙外のときも成功にしない", async () => {
    stubFetch(() => jsonResponse(200, { ...wireLink, status: "weird" }));
    expect(await rejection(makeClient().setProfileLinkPrivate("prof_01", "link_01", true))).toBeInstanceOf(EmumetInvalidResponseError);
    stubFetch(() => new Response("not json", { status: 200 }));
    expect(await rejection(makeClient().setProfileLinkPrivate("prof_01", "link_01", true))).toBeInstanceOf(EmumetInvalidResponseError);
  });

  test("DELETE の 204 以外の 2xx は「解除した」にしない", async () => {
    stubFetch(() => jsonResponse(200, {}));
    expect(await rejection(makeClient().unlinkProfileLink("prof_01", "link_01"))).toBeInstanceOf(EmumetInvalidResponseError);
  });
});

describe("(d) 固定した OpenAPI 契約への適合", () => {
  const listRef = { path: "/api/v1/profiles/{profile_nanoid}/links", method: "get", status: "200" } as const;
  const itemRef = { path: "/api/v1/profiles/{profile_nanoid}/links/{link_id}", method: "patch", status: "200" } as const;

  test("成功応答 fixture (一覧・PATCH) は契約に適合する。停止・解除済み・組織の role・保持者なしも含む", () => {
    expect(violationsForResponse(listRef, wireList)).toEqual([]);
    expect(violationsForResponse(itemRef, wireLink)).toEqual([]);
    const variants = {
      viewer: { can_manage: false, org_role: "member", org_name: "ShuttlePub Team" },
      collection: null,
      items: [
        { ...wireLink, id: "l2", status: "stopped", unlink_reason: "operator", unlinked_at: "2026-11-30T03:15:00Z" },
        { ...wireLink, id: "l3", status: "unlinked", unlink_reason: "account_deactivated", unlinked_at: "2026-12-01T00:00:00Z", client_id: null, service_name: null, official: false, connect_url: null },
        { ...wireLink, id: "l4", status: "unlinked", unlink_reason: "owner", unlinked_at: "2026-12-02T00:00:00Z", relink_available: true },
      ],
    };
    expect(violationsForResponse(listRef, variants)).toEqual([]);
  });

  test("契約が必須とする項目が無い・型違いの応答は不適合と判定される (status / org_role の語彙は契約では string なので、BFF が検証する) (fixture が緩いとこのテストが無意味になるため)", () => {
    const { relink_available: _r, ...without } = wireLink;
    expect(violationsForResponse(itemRef, without)).not.toEqual([]);
    expect(violationsForResponse(itemRef, { ...wireLink, official: "yes" })).not.toEqual([]);
    expect(violationsForResponse(listRef, { items: [] })).not.toEqual([]);
  });

  test("PATCH の要求本文は PatchProfileLinkBody に適合し、未知の項目は不適合 (deny_unknown_fields)", async () => {
    const { calls } = stubFetch(() => jsonResponse(200, wireLink));
    await makeClient().setProfileLinkPrivate("prof_01", "link_01", true);
    const body = JSON.parse(calls[0]?.body ?? "null");
    expect(violationsForSchema("PatchProfileLinkBody", body)).toEqual([]);
    expect(violationsForSchema("PatchProfileLinkBody", { ...body, receive: true })).not.toEqual([]);
  });
});
