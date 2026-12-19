// ============================================================
// MockProfileLinks — 連携管理 (フロー B) の状態を持つ mock
// Emumet の契約 (docs/home-links.md "Link management") をそのまま再現する: 権限・状態の判定と
// relinkAvailable の計算は「サーバー側」であり、画面はその値を読むだけ。
//   PATCH  Member → 403 / 対象なし → 404 / 停止・解除済み → 409 / 要求されていない非公開のオン → 422 / 同じ値 → 200 (何も変えない)
//   DELETE Member → 403 / 対象なし → 404 / 停止・解除済み → 409 / 解除すると保持者なし (自動では移さない)
// シナリオ (profile-links-scenarios.ts) で状態と「次の書き込みの障害」を差し替える。Profile ごとの区別はしない
// (どの Profile を開いても同じ連携を返す。mock 専用)。
// ============================================================

import { EmumetUnavailableError } from "./registration-gate.ts";
import {
  EmumetLinkRejectedError,
  type ProfileLink,
  type ProfileLinks,
  type ProfileLinksClient,
  type ProfileLinkViewer,
} from "./profile-links.ts";
import { LINKS_SCENARIOS, type LinksScenarioName, type MockLinkReadFault, type MockLinkWriteFault } from "./profile-links-scenarios.ts";

export type MockProfileLinksControl = {
  /** シナリオの状態に差し替える (書き込みの障害も含む) */
  reset(name: LinksScenarioName): void;
  /** 現在のシナリオで Account の停止状態を再現するか (index.ts が Account の moderation に反映する) */
  isSuspended(): boolean;
};

export type MockProfileLinks = {
  readonly client: ProfileLinksClient;
  readonly control: MockProfileLinksControl;
};

export type MockProfileLinksOptions = {
  /** 解除した時刻 (試験で固定する)。省略時は現在時刻 */
  readonly now?: () => string;
};

function sameService(a: ProfileLink, b: ProfileLink): boolean {
  // client_id が無い旧い連携は origin で比べる (サーバーの relink_available と同じ規則)
  return a.clientId !== null && b.clientId !== null ? a.clientId === b.clientId : a.origin === b.origin;
}

export function createMockProfileLinks(options: MockProfileLinksOptions = {}): MockProfileLinks {
  const now = options.now ?? (() => new Date().toISOString());
  let viewer: ProfileLinkViewer = LINKS_SCENARIOS.default.viewer;
  let items: ProfileLink[] = [];
  let writeFault: MockLinkWriteFault | null = null;
  let readFault: MockLinkReadFault | null = null;
  let suspended = false;

  /** 解除済み (本人の解除) の行を作る。保持者でなくなり、連携中の行ではなくなる */
  function unlinked(link: ProfileLink): ProfileLink {
    return {
      ...link,
      status: "UNLINKED",
      unlinkReason: "OWNER",
      unlinkedAt: now(),
      permissions: { ...link.permissions, collection: false },
    };
  }

  /** サーバーが計算する値。連携中の同じサービスが無く、管理できる人が見ていて、停止でない解除済みの行だけ */
  function withRelink(link: ProfileLink): ProfileLink {
    const available =
      link.status === "UNLINKED" &&
      viewer.canManage &&
      !items.some((other) => other.status === "ACTIVE" && sameService(other, link));
    return { ...link, relinkAvailable: available };
  }

  function snapshot(): ProfileLinks {
    const holder = items.find((link) => link.status === "ACTIVE" && link.permissions.collection);
    return {
      viewer,
      collection: holder === undefined ? null : { linkId: holder.id, origin: holder.origin },
      items: items.map(withRelink),
    };
  }

  /** 認可 → 対象 → 障害の順 (サーバーは権限のない人に対象の有無を教えない) */
  function target(linkId: string): ProfileLink {
    if (!viewer.canManage) throw new EmumetLinkRejectedError("FORBIDDEN");
    const link = items.find((item) => item.id === linkId);
    if (link === undefined) throw new EmumetLinkRejectedError("NOT_FOUND");
    if (writeFault === "unavailable") {
      writeFault = null;
      throw new EmumetUnavailableError("mock Emumet link management is unavailable");
    }
    if (writeFault === "already_unlinked") {
      writeFault = null;
      replace(unlinked(link));
    }
    const current = items.find((item) => item.id === linkId) as ProfileLink;
    if (current.status !== "ACTIVE") throw new EmumetLinkRejectedError("LINK_ALREADY_UNLINKED");
    return current;
  }

  function replace(next: ProfileLink): void {
    items = items.map((item) => (item.id === next.id ? next : item));
  }

  return {
    control: {
      reset(name: LinksScenarioName): void {
        const scenario = LINKS_SCENARIOS[name];
        viewer = scenario.viewer;
        items = [...scenario.items];
        writeFault = scenario.writeFault;
        readFault = "readFault" in scenario ? scenario.readFault : null;
        suspended = scenario.suspended;
      },
      isSuspended: () => suspended,
    },
    client: {
      async listProfileLinks(): Promise<ProfileLinks> {
        if (readFault === "unavailable") {
          readFault = null;
          throw new EmumetUnavailableError("mock Emumet link management is unavailable");
        }
        return snapshot();
      },

      async setProfileLinkPrivate(_profileId: string, linkId: string, enabled: boolean): Promise<ProfileLink> {
        const link = target(linkId);
        if (enabled && !(link.privateRequested && link.permissions.receive)) {
          throw new EmumetLinkRejectedError("PRIVATE_NOT_REQUESTED");
        }
        if (link.permissions.receivePrivate !== enabled) {
          replace({ ...link, permissions: { ...link.permissions, receivePrivate: enabled } });
        }
        return withRelink(items.find((item) => item.id === linkId) as ProfileLink);
      },

      async unlinkProfileLink(_profileId: string, linkId: string): Promise<void> {
        replace(unlinked(target(linkId)));
      },
    },
  };
}
