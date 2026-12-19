// ============================================================
// Profile の連携 (フロー B: link-management-web) — クライアント契約
// DTO は bff/schema.graphql と同じ camelCase 形状。real (profile-links-real.ts) が Emumet REST
// (GET/PATCH/DELETE /api/v1/profiles/{profile_nanoid}/links[/{link_id}]、snake_case) から変換し、
// mock (profile-links-mock.ts) が同一契約で実装する。
//
// 権限・可否・再連携の判断は Emumet (サーバー) が行い、BFF はその値をそのまま返す (再計算しない):
//   viewer.canManage / viewer.orgRole / status / relinkAvailable / privateRequested / permissions
// 失敗は下の例外クラスで区別する (HTTP ステータスの写しではなく、UI が別々に扱う種別):
//   EmumetLinkRejectedError   403 FORBIDDEN / 404 NOT_FOUND / 409 LINK_ALREADY_UNLINKED / 422 PRIVATE_NOT_REQUESTED
//   EmumetUnavailableError    503 とネットワーク断・時間切れ (一時障害。retryable)
//   EmumetInvalidResponseError 契約に反する 2xx 応答
//   EmumetApiError            その他 (401 など)
// ============================================================

export type ProfileLinkStatus = "ACTIVE" | "STOPPED" | "UNLINKED";
export type ProfileLinkUnlinkReason = "OWNER" | "OPERATOR" | "ACCOUNT_DEACTIVATED";
export type ProfileLinkOrgRole = "OWNER" | "ADMIN" | "MEMBER";

export type ProfileLinkPermissions = {
  readonly sign: boolean;
  readonly receive: boolean;
  readonly receivePrivate: boolean;
  readonly collection: boolean;
};

export type ProfileLink = {
  readonly id: string;
  readonly status: ProfileLinkStatus;
  readonly unlinkReason: ProfileLinkUnlinkReason | null;
  readonly clientId: string | null;
  /** 同意時の snapshot。旧い連携では null */
  readonly serviceName: string | null;
  /** 同意時の snapshot。旧い連携では false */
  readonly official: boolean;
  readonly origin: string;
  readonly connectUrl: string | null;
  readonly linkedAt: string;
  readonly unlinkedAt: string | null;
  readonly permissions: ProfileLinkPermissions;
  /** 直近の同意で非公開の受け取りが要求されたか。false のときオンにできない */
  readonly privateRequested: boolean;
  readonly relinkAvailable: boolean;
};

export type ProfileLinkViewer = {
  readonly canManage: boolean;
  /** 個人の Profile では null */
  readonly orgRole: ProfileLinkOrgRole | null;
  /** 組織の Profile のとき組織名。個人の Profile では null (orgRole が null のときだけ null) */
  readonly orgName: string | null;
};

/** 現在のコレクション保持者 (active な link)。保持者がいなければ ProfileLinks.collection は null */
export type ProfileLinkCollection = {
  readonly linkId: string;
  readonly origin: string;
};

export type ProfileLinks = {
  readonly viewer: ProfileLinkViewer;
  readonly collection: ProfileLinkCollection | null;
  readonly items: readonly ProfileLink[];
};

/** Emumet が problem+json の code で返す拒否 (UI が別々に扱う 4 種) */
export type ProfileLinkRejection = "FORBIDDEN" | "NOT_FOUND" | "LINK_ALREADY_UNLINKED" | "PRIVATE_NOT_REQUESTED";

export class EmumetLinkRejectedError extends Error {
  readonly rejection: ProfileLinkRejection;
  constructor(rejection: ProfileLinkRejection) {
    super(`Emumet rejected the link request: ${rejection}`);
    this.name = "EmumetLinkRejectedError";
    this.rejection = rejection;
  }
}

export interface ProfileLinksClient {
  /** GET /api/v1/profiles/{profile_nanoid}/links。解除済み・停止の行も含む (どの行を出すかは Emumet が決める) */
  listProfileLinks(profileId: string): Promise<ProfileLinks>;
  /** PATCH .../links/{link_id} {"receive_private": enabled}。変更後の 1 行を返す。同じ値なら何も書かれずに 200 */
  setProfileLinkPrivate(profileId: string, linkId: string, enabled: boolean): Promise<ProfileLink>;
  /** DELETE .../links/{link_id}。この要求で解除したときだけ解決する。既に解除済みは LINK_ALREADY_UNLINKED */
  unlinkProfileLink(profileId: string, linkId: string): Promise<void>;
}
