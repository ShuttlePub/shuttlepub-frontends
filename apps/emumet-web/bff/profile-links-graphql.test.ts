// ============================================================
// Profile の連携 (フロー B) の GraphQL 統合テスト
//  (a) profileLinks / setProfileLinkPrivate / unlinkProfileLink (mock): 形・値をそのまま返す
//  (b) 失敗は extensions.code で区別する: FORBIDDEN / NOT_FOUND / LINK_ALREADY_UNLINKED / PRIVATE_NOT_REQUESTED /
//      TEMPORARILY_UNAVAILABLE (retryable) / INVALID_UPSTREAM_RESPONSE / UPSTREAM_ERROR (retryable) / UNAUTHENTICATED
//  (c) HTTP 経路 (createYogaHandler + real Emumet client + fetch stub) でも分類が保たれ、上流の本文が漏れない
// ============================================================

import { afterEach, describe, expect, test } from "bun:test";
import { graphql, type GraphQLSchema } from "graphql";
import type { SessionAdapter } from "@shuttlepub/auth-bun";
import { buildContext, type GraphQLContext } from "./context.ts";
import { createYogaHandler } from "./server.ts";
import { makeSchema } from "./schema.ts";
import { resolvers } from "./resolvers.ts";
import { createMockEmumetClient } from "./emumet/mock.ts";
import { createRealEmumetClient } from "./emumet/real.ts";
import { EmumetApiError, type EmumetClient } from "./emumet/client.ts";
import { EmumetLinkRejectedError } from "./emumet/profile-links.ts";
import { EmumetInvalidResponseError, EmumetUnavailableError } from "./emumet/registration-gate.ts";
import { stubFetch } from "./test-utils.ts";

const schema: GraphQLSchema = makeSchema(resolvers);

const stubAdapter: SessionAdapter = {
  getSession: () => Promise.resolve({ accessToken: "test-token" }),
  refreshSessionIfNeeded: (session) => Promise.resolve({ kind: "fresh", accessToken: session.accessToken }),
  sealSessionCookie: () => Promise.resolve(""),
  clearSessionCookie: () => "",
};
const nullSessionAdapter: SessionAdapter = { ...stubAdapter, getSession: () => Promise.resolve(null) };

function authenticated(emumet: EmumetClient): Promise<GraphQLContext> {
  return buildContext(new Request("http://localhost/graphql"), { adapter: stubAdapter, createEmumetClient: () => emumet });
}

function run(source: string, context: GraphQLContext, variableValues?: Record<string, unknown>) {
  return graphql({ schema, source, contextValue: context, variableValues });
}

function errorOf(result: Awaited<ReturnType<typeof run>>) {
  const error = result.errors?.[0];
  expect(error, "expected a GraphQL error").toBeDefined();
  return error!;
}

const LIST = `query L($id: ID!) { profileLinks(profileId: $id) {
  viewer { canManage orgRole orgName }
  collection { linkId origin }
  items { id status unlinkReason clientId serviceName official origin connectUrl linkedAt unlinkedAt
    permissions { sign receive receivePrivate collection } privateRequested relinkAvailable }
} }`;
const SET = "mutation S($p: ID!, $l: ID!, $e: Boolean!) { setProfileLinkPrivate(profileId: $p, linkId: $l, enabled: $e) { id status permissions { receivePrivate } } }";
const UNLINK = "mutation U($p: ID!, $l: ID!) { unlinkProfileLink(profileId: $p, linkId: $l) }";

describe("(a) mock への読取・変更", () => {
  test("profileLinks: viewer・collection・items を値のまま返す (enum は大文字)", async () => {
    const emumet = createMockEmumetClient();
    emumet.profileLinksControl.reset("cut");
    const result = await run(LIST, await authenticated(emumet), { id: "prof_01" });
    expect(result.errors).toBeUndefined();
    const links = result.data?.["profileLinks"] as {
      viewer: unknown;
      collection: unknown;
      items: Array<{ id: string; status: string; unlinkReason: string | null; relinkAvailable: boolean }>;
    };
    expect(links.viewer).toEqual({ canManage: true, orgRole: null, orgName: null });
    expect(links.collection).toEqual({ linkId: "link_01", origin: "https://booskiff.example" });
    expect(links.items.map((l) => [l.id, l.status, l.unlinkReason, l.relinkAvailable])).toEqual([
      ["link_01", "ACTIVE", null, false],
      ["link_02", "ACTIVE", null, false],
      ["link_03", "ACTIVE", null, false],
      ["link_04", "STOPPED", "OPERATOR", false],
      ["link_05", "UNLINKED", "OWNER", false],
      ["link_06", "UNLINKED", "OWNER", true],
    ]);
  });

  test("組織の role (orgRole) が enum で、組織名 (orgName) が文字列で返る", async () => {
    const emumet = createMockEmumetClient();
    emumet.profileLinksControl.reset("org-member");
    const result = await run("{ profileLinks(profileId: \"prof_01\") { viewer { canManage orgRole orgName } } }", await authenticated(emumet));
    expect(result.data).toEqual({ profileLinks: { viewer: { canManage: false, orgRole: "MEMBER", orgName: "ShuttlePub Team" } } });
  });

  test("setProfileLinkPrivate は変更後の 1 行を返し、unlinkProfileLink は true を返す。解除後の再解除は LINK_ALREADY_UNLINKED", async () => {
    const emumet = createMockEmumetClient();
    emumet.profileLinksControl.reset("multi");
    const context = await authenticated(emumet);
    const set = await run(SET, context, { p: "prof_01", l: "link_03", e: true });
    expect(set.data).toEqual({ setProfileLinkPrivate: { id: "link_03", status: "ACTIVE", permissions: { receivePrivate: true } } });
    const first = await run(UNLINK, context, { p: "prof_01", l: "link_03" });
    expect(first.data).toEqual({ unlinkProfileLink: true });
    const second = await run(UNLINK, context, { p: "prof_01", l: "link_03" });
    expect(errorOf(second).extensions?.["code"]).toBe("LINK_ALREADY_UNLINKED");
  });

  test("要求されていない非公開のオン → PRIVATE_NOT_REQUESTED、member の変更 → FORBIDDEN、対象なし → NOT_FOUND", async () => {
    const emumet = createMockEmumetClient();
    emumet.profileLinksControl.reset("multi");
    const context = await authenticated(emumet);
    expect(errorOf(await run(SET, context, { p: "prof_01", l: "link_02", e: true })).extensions?.["code"]).toBe("PRIVATE_NOT_REQUESTED");
    expect(errorOf(await run(SET, context, { p: "prof_01", l: "nope", e: true })).extensions?.["code"]).toBe("NOT_FOUND");
    emumet.profileLinksControl.reset("org-member");
    expect(errorOf(await run(UNLINK, context, { p: "prof_01", l: "link_01" })).extensions?.["code"]).toBe("FORBIDDEN");
  });

  test("未認証は UNAUTHENTICATED (Emumet を呼ばない)", async () => {
    const emumet = createMockEmumetClient();
    const context = await buildContext(new Request("http://localhost/graphql"), { adapter: nullSessionAdapter, createEmumetClient: () => emumet });
    expect(errorOf(await run(LIST, context, { id: "prof_01" })).extensions?.["code"]).toBe("UNAUTHENTICATED");
    expect(errorOf(await run(UNLINK, context, { p: "prof_01", l: "link_01" })).extensions?.["code"]).toBe("UNAUTHENTICATED");
  });

  test("スキーマに組織コンテキストの引数・actor・generation は無い", async () => {
    const result = await graphql({
      schema,
      source: "{ q: __type(name: \"Query\") { fields { name args { name } } } m: __type(name: \"Mutation\") { fields { name args { name } } } l: __type(name: \"ProfileLink\") { fields { name } } }",
    });
    const data = result.data as { q: { fields: Array<{ name: string; args: Array<{ name: string }> }> }; m: typeof data.q; l: { fields: Array<{ name: string }> } };
    expect(data.q.fields.find((f) => f.name === "profileLinks")?.args.map((a) => a.name)).toEqual(["profileId"]);
    expect(data.m.fields.find((f) => f.name === "setProfileLinkPrivate")?.args.map((a) => a.name)).toEqual(["profileId", "linkId", "enabled"]);
    expect(data.m.fields.find((f) => f.name === "unlinkProfileLink")?.args.map((a) => a.name)).toEqual(["profileId", "linkId"]);
    expect(data.l.fields.map((f) => f.name)).not.toContain("actor");
    expect(data.l.fields.map((f) => f.name)).not.toContain("generation");
  });
});

describe("(b) 上流の失敗の分類", () => {
  function failing(error: Error): EmumetClient {
    const emumet = createMockEmumetClient();
    const fail = () => Promise.reject(error);
    return { ...emumet, listProfileLinks: fail, setProfileLinkPrivate: fail, unlinkProfileLink: fail };
  }

  const cases: ReadonlyArray<readonly [string, Error, string, boolean | undefined]> = [
    ["403", new EmumetLinkRejectedError("FORBIDDEN"), "FORBIDDEN", undefined],
    ["404", new EmumetLinkRejectedError("NOT_FOUND"), "NOT_FOUND", undefined],
    ["409", new EmumetLinkRejectedError("LINK_ALREADY_UNLINKED"), "LINK_ALREADY_UNLINKED", undefined],
    ["422", new EmumetLinkRejectedError("PRIVATE_NOT_REQUESTED"), "PRIVATE_NOT_REQUESTED", undefined],
    ["503・ネットワーク断", new EmumetUnavailableError("down"), "TEMPORARILY_UNAVAILABLE", true],
    ["契約違反の応答", new EmumetInvalidResponseError("bad body"), "INVALID_UPSTREAM_RESPONSE", undefined],
    ["500", new EmumetApiError(500, "secret upstream body"), "UPSTREAM_ERROR", true],
    ["401", new EmumetApiError(401, ""), "UNAUTHENTICATED", undefined],
  ];

  for (const [label, error, expected, retryable] of cases) {
    test(`${label} → ${expected}`, async () => {
      const context = await authenticated(failing(error));
      for (const result of [
        await run(LIST, context, { id: "prof_01" }),
        await run(SET, context, { p: "prof_01", l: "link_01", e: false }),
        await run(UNLINK, context, { p: "prof_01", l: "link_01" }),
      ]) {
        const graphQLError = errorOf(result);
        expect(graphQLError.extensions?.["code"]).toBe(expected);
        expect(graphQLError.extensions?.["retryable"]).toBe(retryable);
        expect(graphQLError.message).not.toContain("secret upstream body");
      }
    });
  }

  test("想定外の例外は INTERNAL_SERVER_ERROR (詳細を出さない)", async () => {
    const context = await authenticated(failing(new Error("boom")));
    const error = errorOf(await run(LIST, context, { id: "prof_01" }));
    expect(error.extensions?.["code"]).toBe("INTERNAL_SERVER_ERROR");
    expect(error.message).toBe("Internal server error");
  });
});

describe("(c) HTTP 経路 (Yoga + real Emumet client)", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    Object.assign(globalThis, { fetch: originalFetch });
  });

  async function post(query: string, variables: Record<string, unknown>) {
    const handler = createYogaHandler(stubAdapter, (token) => createRealEmumetClient({ baseUrl: "http://emumet.test" }, token));
    const response = await handler(
      new Request("http://localhost/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
      }),
    );
    return (await response.json()) as { data?: unknown; errors?: Array<{ message: string; extensions?: Record<string, unknown> }> };
  }

  test("409 problem+json は LINK_ALREADY_UNLINKED として届き、上流の本文は漏れない", async () => {
    stubFetch(
      () =>
        new Response(JSON.stringify({ code: "link_already_unlinked", detail: "internal detail" }), {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        }),
    );
    const body = await post(UNLINK, { p: "prof_01", l: "link_01" });
    expect(body.errors?.[0]?.extensions?.["code"]).toBe("LINK_ALREADY_UNLINKED");
    expect(JSON.stringify(body)).not.toContain("internal detail");
  });

  test("503 とネットワーク断は TEMPORARILY_UNAVAILABLE (retryable)。X-Organization-Id は送らない", async () => {
    const { calls } = stubFetch(() => new Response("", { status: 503, headers: { "Retry-After": "1" } }));
    const unavailable = await post(SET, { p: "prof_01", l: "link_01", e: true });
    expect(unavailable.errors?.[0]?.extensions).toMatchObject({ code: "TEMPORARILY_UNAVAILABLE", retryable: true });
    stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    const offline = await post(LIST, { id: "prof_01" });
    expect(offline.errors?.[0]?.extensions).toMatchObject({ code: "TEMPORARILY_UNAVAILABLE", retryable: true });
    expect(Object.keys(calls[0]?.headers ?? {}).map((h) => h.toLowerCase())).not.toContain("x-organization-id");
  });

  test("422 は PRIVATE_NOT_REQUESTED、403 は FORBIDDEN、404 は NOT_FOUND", async () => {
    for (const [status, code, expected] of [
      [422, "private_not_requested", "PRIVATE_NOT_REQUESTED"],
      [403, "not_permitted", "FORBIDDEN"],
      [404, "not_found", "NOT_FOUND"],
    ] as const) {
      stubFetch(() => new Response(JSON.stringify({ code }), { status, headers: { "Content-Type": "application/problem+json" } }));
      const body = await post(SET, { p: "prof_01", l: "link_01", e: true });
      expect(body.errors?.[0]?.extensions?.["code"]).toBe(expected);
    }
  });
});
