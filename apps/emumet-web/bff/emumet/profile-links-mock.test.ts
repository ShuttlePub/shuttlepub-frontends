// ============================================================
// MockProfileLinks の状態遷移とシナリオ (フロー B)
// mock は Emumet の契約どおりに振る舞う (権限・409・422・同値・保持者なし・relinkAvailable はサーバー側の計算)
// ============================================================

import { describe, expect, test } from "bun:test";
import { createMockEmumetClient } from "./mock.ts";
import { createMockProfileLinks } from "./profile-links-mock.ts";
import { LINKS_SCENARIOS, isLinksScenario, type LinksScenarioName } from "./profile-links-scenarios.ts";
import { EmumetLinkRejectedError, type ProfileLinksClient } from "./profile-links.ts";
import { EmumetUnavailableError } from "./registration-gate.ts";

const FIXED = "2026-12-15T00:00:00.000Z";

function mock(name: LinksScenarioName): ReturnType<typeof createMockProfileLinks> {
  const links = createMockProfileLinks({ now: () => FIXED });
  links.control.reset(name);
  return links;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

async function rejected(promise: Promise<unknown>, expected: string): Promise<void> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(EmumetLinkRejectedError);
  expect((error as EmumetLinkRejectedError).rejection).toBe(expected as never);
}

const P = "prof_01";
const rowOf = async (client: ProfileLinksClient, id: string) => (await client.listProfileLinks(P)).items.find((l) => l.id === id);

describe("シナリオ", () => {
  test("既定は連携なし (他の画面の撮影を変えない)。名前の検査は語彙だけを通す", async () => {
    const links = createMockProfileLinks();
    expect(await links.client.listProfileLinks(P)).toEqual({ viewer: { canManage: true, orgRole: null, orgName: null }, collection: null, items: [] });
    expect(isLinksScenario("multi")).toBe(true);
    expect(isLinksScenario("constructor")).toBe(false);
    expect(isLinksScenario(undefined)).toBe(false);
  });

  test("none / one / multi / cut の件数と保持者", async () => {
    const counts: Array<[LinksScenarioName, number, string | null]> = [
      ["none", 0, null],
      ["one", 1, "link_01"],
      ["multi", 3, "link_01"],
      ["multi-no-holder", 3, null],
      ["cut", 6, "link_01"],
    ];
    for (const [name, count, holder] of counts) {
      const snapshot = await mock(name).client.listProfileLinks(P);
      expect(snapshot.items).toHaveLength(count);
      expect(snapshot.collection?.linkId ?? null).toBe(holder);
    }
  });

  test("cut: 停止の行と、同じサービスの連携中・解除済みが 2 行並ぶ。再連携は連携中のサービスが無い行だけ", async () => {
    const { items } = await mock("cut").client.listProfileLinks(P);
    const byId = Object.fromEntries(items.map((l) => [l.id, l]));
    expect(byId["link_04"]).toMatchObject({ status: "STOPPED", unlinkReason: "OPERATOR", relinkAvailable: false });
    expect(byId["link_03"]).toMatchObject({ status: "ACTIVE", serviceName: "Gallery" });
    expect(byId["link_05"]).toMatchObject({ status: "UNLINKED", serviceName: "Gallery", relinkAvailable: false });
    expect(byId["link_06"]).toMatchObject({ status: "UNLINKED", relinkAvailable: true });
  });

  test("組織: admin は管理でき、member は閲覧のみ (再連携も出ない)", async () => {
    expect((await mock("org-admin").client.listProfileLinks(P)).viewer).toEqual({ canManage: true, orgRole: "ADMIN", orgName: "ShuttlePub Team" });
    const member = await mock("org-member").client.listProfileLinks(P);
    expect(member.viewer).toEqual({ canManage: false, orgRole: "MEMBER", orgName: "ShuttlePub Team" });
    expect(member.items.every((l) => !l.relinkAvailable)).toBe(true);
  });

  test("シナリオの切替は前の変更を引きずらない", async () => {
    const links = mock("multi");
    await links.client.unlinkProfileLink(P, "link_02");
    links.control.reset("multi");
    expect((await rowOf(links.client, "link_02"))?.status).toBe("ACTIVE");
  });

  test("susp はモックの Account を停止にし、他のシナリオで戻す (他の制御の停止は触らない)", async () => {
    const client = createMockEmumetClient();
    client.profileIdentityControl.setModeration("acc_02", { type: "BANNED", reason: "x", suspendedAt: null, expiresAt: null, bannedAt: "2026-12-01T00:00:00Z" });
    client.profileLinksControl.reset("susp");
    const suspended = await client.listAccounts();
    expect(suspended.items.find((a) => a.id === "acc_01")?.moderation?.type).toBe("SUSPENDED");
    expect(suspended.items.find((a) => a.id === "acc_02")?.moderation?.type).toBe("BANNED");
    client.profileLinksControl.reset("multi");
    const restored = await client.listAccounts();
    expect(restored.items.find((a) => a.id === "acc_01")?.moderation).toBeNull();
    expect(restored.items.find((a) => a.id === "acc_02")?.moderation?.type).toBe("BANNED");
    expect((await client.listProfileLinks(P)).items).toHaveLength(3);
  });
});

describe("非公開の切替 (PATCH)", () => {
  test("オン → オフ → オン。変更後の 1 行を返し、一覧にも反映される", async () => {
    const { client } = mock("multi");
    expect((await client.setProfileLinkPrivate(P, "link_03", false)).permissions.receivePrivate).toBe(false);
    expect((await rowOf(client, "link_03"))?.permissions.receivePrivate).toBe(false);
    expect((await client.setProfileLinkPrivate(P, "link_03", true)).permissions.receivePrivate).toBe(true);
  });

  test("同じ値は 200 で何も変えない", async () => {
    const { client } = mock("multi");
    const before = await client.listProfileLinks(P);
    await client.setProfileLinkPrivate(P, "link_01", true);
    expect(await client.listProfileLinks(P)).toEqual(before);
  });

  test("要求されていない非公開のオンは 422 で何も変えない (オフは通る)", async () => {
    const { client } = mock("multi");
    await rejected(client.setProfileLinkPrivate(P, "link_02", true), "PRIVATE_NOT_REQUESTED");
    expect((await rowOf(client, "link_02"))?.permissions.receivePrivate).toBe(false);
    expect((await client.setProfileLinkPrivate(P, "link_02", false)).permissions.receivePrivate).toBe(false);
  });

  test("member は 403 (対象の有無を教えない)、対象なしは 404", async () => {
    const member = mock("org-member").client;
    await rejected(member.setProfileLinkPrivate(P, "link_01", false), "FORBIDDEN");
    await rejected(member.setProfileLinkPrivate(P, "nope", false), "FORBIDDEN");
    await rejected(mock("multi").client.setProfileLinkPrivate(P, "nope", false), "NOT_FOUND");
  });

  test("停止・解除済みは 409 で何も変えない", async () => {
    const { client } = mock("cut");
    await rejected(client.setProfileLinkPrivate(P, "link_04", false), "LINK_ALREADY_UNLINKED");
    await rejected(client.setProfileLinkPrivate(P, "link_05", false), "LINK_ALREADY_UNLINKED");
  });
});

describe("解除 (DELETE)", () => {
  test("1 回目は成功し、2 回目は 409。解除日が付き、再連携が出る", async () => {
    const { client } = mock("multi");
    await client.unlinkProfileLink(P, "link_02");
    const row = await rowOf(client, "link_02");
    expect(row).toMatchObject({ status: "UNLINKED", unlinkReason: "OWNER", unlinkedAt: FIXED, relinkAvailable: true });
    await rejected(client.unlinkProfileLink(P, "link_02"), "LINK_ALREADY_UNLINKED");
  });

  test("保持者を解除しても他の link に自動では移らない (collection は null)", async () => {
    const { client } = mock("multi");
    await client.unlinkProfileLink(P, "link_01");
    const snapshot = await client.listProfileLinks(P);
    expect(snapshot.collection).toBeNull();
    expect(snapshot.items.filter((l) => l.permissions.collection)).toHaveLength(0);
  });

  test("同じサービスと再び連携中なら、解除済みの行に再連携は出ない", async () => {
    const { client } = mock("cut");
    await client.unlinkProfileLink(P, "link_03");
    expect((await rowOf(client, "link_05"))?.relinkAvailable).toBe(true);
  });

  test("member は 403、停止の行は 409、対象なしは 404", async () => {
    await rejected(mock("org-member").client.unlinkProfileLink(P, "link_01"), "FORBIDDEN");
    await rejected(mock("cut").client.unlinkProfileLink(P, "link_04"), "LINK_ALREADY_UNLINKED");
    await rejected(mock("multi").client.unlinkProfileLink(P, "nope"), "NOT_FOUND");
  });
});

describe("次の書き込みの障害 (1 回だけ)", () => {
  test("save-fail: 1 回目は一時障害で何も書かれず、再試行は成功する", async () => {
    const { client } = mock("save-fail");
    expect(await rejection(client.setProfileLinkPrivate(P, "link_03", false))).toBeInstanceOf(EmumetUnavailableError);
    expect((await rowOf(client, "link_03"))?.permissions.receivePrivate).toBe(true);
    expect((await client.setProfileLinkPrivate(P, "link_03", false)).permissions.receivePrivate).toBe(false);
  });

  test("gone: 1 回目は別の場所で解除済みだった (409)。一覧は解除済みになり、以降は通常どおり", async () => {
    const { client } = mock("gone");
    await rejected(client.unlinkProfileLink(P, "link_02"), "LINK_ALREADY_UNLINKED");
    expect((await rowOf(client, "link_02"))?.status).toBe("UNLINKED");
    await client.unlinkProfileLink(P, "link_03");
    expect((await rowOf(client, "link_03"))?.status).toBe("UNLINKED");
  });
});

describe("一覧の取得の障害 (1 回だけ)", () => {
  test("load-fail: 1 回目の取得は一時障害。再試行は読めて、さらに reset すればまた失敗する", async () => {
    const links = mock("load-fail");
    expect(await rejection(links.client.listProfileLinks(P))).toBeInstanceOf(EmumetUnavailableError);
    expect((await links.client.listProfileLinks(P)).items).toHaveLength(3);
    links.control.reset("load-fail");
    expect(await rejection(links.client.listProfileLinks(P))).toBeInstanceOf(EmumetUnavailableError);
    links.control.reset("multi");
    expect((await links.client.listProfileLinks(P)).items).toHaveLength(3);
  });
});

describe("全シナリオは契約どおりの行を返す", () => {
  test("status と unlinkReason の整合・停止/解除済みの保持者なし", async () => {
    for (const name of Object.keys(LINKS_SCENARIOS) as LinksScenarioName[]) {
      const { client } = mock(name);
      // 一覧の取得の障害は 1 回だけ (上の「一覧の取得の障害」で確かめる)。ここでは障害を使い切ってから読む
      if ("readFault" in LINKS_SCENARIOS[name]) await rejection(client.listProfileLinks(P));
      const snapshot = await client.listProfileLinks(P);
      for (const link of snapshot.items) {
        expect(link.status === "ACTIVE").toBe(link.unlinkReason === null);
        if (link.status !== "ACTIVE") expect(snapshot.collection?.linkId).not.toBe(link.id);
        expect(link.origin.startsWith("https://")).toBe(true);
      }
    }
  });
});
