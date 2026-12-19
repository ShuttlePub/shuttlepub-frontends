// ============================================================
// 連携管理 (フロー B) の mock シナリオ。モック B v3 の状態表 (b1・b3・b5、組織、停止、解除済み、結果) を、
// 状態を持つ mock (profile-links-mock.ts) の初期状態と「次の書き込みの障害」で再現する。
// 開発用 mock サーバー (POST /__mock/links/scenario) と frontend visual の撮影で同じ定義を使う。
// 実 Emumet 接続 (USE_MOCK=false) では使われない。
// ============================================================

import type { ProfileLink, ProfileLinkViewer } from "./profile-links.ts";

/** 次の書き込み (PATCH / DELETE) に起こす障害。起こるのは 1 回だけで、以降は通常どおり動く */
export type MockLinkWriteFault =
  /** 503 temporarily_unavailable (一時障害。何も書かれない) */
  | "unavailable"
  /** 別のタブ・端末で先に解除されていた (その link を解除済みにしてから処理する → 409) */
  | "already_unlinked";

/** 次の一覧の取得に起こす障害。起こるのは 1 回だけで、以降は通常どおり動く (初回の取得の失敗と、「再試行」で読めることの確認用) */
export type MockLinkReadFault =
  /** 503 temporarily_unavailable (一時障害) */
  "unavailable";

export type MockLinksScenarioState = {
  readonly viewer: ProfileLinkViewer;
  readonly items: readonly ProfileLink[];
  readonly writeFault: MockLinkWriteFault | null;
  /** 次の一覧の取得の障害 (省略はなし) */
  readonly readFault?: MockLinkReadFault;
  /** 対象 Account (Profile の持ち主) の停止状態 ("susp") を再現するか。Profile の停止帯の元になる */
  readonly suspended: boolean;
};

const ALL = { sign: true, receive: true, receivePrivate: false, collection: false } as const;

/** コレクションの保持者。署名・受け取り・コレクションと、非公開 (オン) */
const holder: ProfileLink = {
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
};

/** 署名と受け取りだけ。非公開は要求されていない (「要求なし」) */
const notes: ProfileLink = {
  id: "link_02",
  status: "ACTIVE",
  unlinkReason: null,
  clientId: "client_notes",
  serviceName: "Notebook",
  official: false,
  origin: "https://notes.example",
  connectUrl: "https://notes.example/emumet",
  linkedAt: "2026-11-20T12:30:00Z",
  unlinkedAt: null,
  permissions: { ...ALL },
  privateRequested: false,
  relinkAvailable: false,
};

/** 署名と受け取りだけ。非公開は要求されていて、オン (モック B v3 の multi の 2 行目と同じ)。連携先の案内 URL が無い (トップへ) */
const gallery: ProfileLink = {
  id: "link_03",
  status: "ACTIVE",
  unlinkReason: null,
  clientId: "client_gallery",
  serviceName: "Gallery",
  official: false,
  origin: "https://gallery.example",
  connectUrl: null,
  linkedAt: "2026-12-01T18:45:00Z",
  unlinkedAt: null,
  permissions: { ...ALL, receivePrivate: true },
  privateRequested: true,
  relinkAvailable: false,
};

/** 運営により切断された連携 (停止。操作できない) */
const stopped: ProfileLink = {
  id: "link_04",
  status: "STOPPED",
  unlinkReason: "OPERATOR",
  clientId: "client_spam",
  serviceName: "Spamhub",
  official: false,
  origin: "https://spamhub.example",
  connectUrl: "https://spamhub.example/connect",
  linkedAt: "2026-10-05T07:00:00Z",
  unlinkedAt: "2026-11-30T03:15:00Z",
  permissions: { ...ALL },
  privateRequested: false,
  relinkAvailable: false,
};

/** 本人が解除した連携。同じサービスに連携中の行 (gallery) があるので、再連携は出ない */
const galleryOld: ProfileLink = {
  id: "link_05",
  status: "UNLINKED",
  unlinkReason: "OWNER",
  clientId: "client_gallery",
  serviceName: "Gallery",
  official: false,
  origin: "https://gallery.example",
  connectUrl: null,
  linkedAt: "2026-09-12T10:00:00Z",
  unlinkedAt: "2026-11-28T21:05:00Z",
  permissions: { ...ALL },
  privateRequested: false,
  relinkAvailable: false,
};

/** 本人が解除した連携。同じサービスに連携中の行が無いので、再連携が出る */
const reader: ProfileLink = {
  id: "link_06",
  status: "UNLINKED",
  unlinkReason: "OWNER",
  clientId: "client_reader",
  serviceName: "Reader",
  official: false,
  origin: "https://reader.example",
  connectUrl: "https://reader.example/connect",
  linkedAt: "2026-08-20T08:00:00Z",
  unlinkedAt: "2026-10-18T16:40:00Z",
  permissions: { sign: true, receive: true, receivePrivate: false, collection: false },
  privateRequested: false,
  relinkAvailable: true,
};

const owner: ProfileLinkViewer = { canManage: true, orgRole: null, orgName: null };
/** モック B v3 の multi と同じ並び (保持者・非公開オン・非公開オフ (ここでは要求なし)) */
const multi = [holder, gallery, notes] as const;

export const LINKS_SCENARIOS = {
  /** mock の起動直後と同じ (連携なし・個人の Profile)。他の画面の撮影はこれに戻してから行う */
  default: { viewer: owner, items: [], writeFault: null, suspended: false },
  /** b1: 連携なし */
  none: { viewer: owner, items: [], writeFault: null, suspended: false },
  /** b1: 1 件 (コレクションの保持者自身) */
  one: { viewer: owner, items: [holder], writeFault: null, suspended: false },
  /** b1: 複数 (Booskiff がコレクションの保持者。Gallery は非公開オン、Notebook は非公開の要求なし) */
  multi: { viewer: owner, items: multi, writeFault: null, suspended: false },
  /** b3: コレクションの保持者がいない (保持者は解除済みで、他の link に移っていない) */
  "multi-no-holder": {
    viewer: owner,
    items: [
      { ...holder, status: "UNLINKED", unlinkReason: "OWNER", unlinkedAt: "2026-12-02T00:00:00Z", relinkAvailable: true },
      notes,
      gallery,
    ],
    writeFault: null,
    suspended: false,
  },
  /** b1: 停止と、閉じた解除済み (同じサービスの連携中と解除済みが 2 行並ぶ。再連携は Reader にだけ出る) */
  cut: { viewer: owner, items: [holder, notes, gallery, stopped, galleryOld, reader], writeFault: null, suspended: false },
  /** b1: Profile の停止中 (帯。行は薄くなるが、操作はできる) */
  susp: { viewer: owner, items: multi, writeFault: null, suspended: true },
  /** 組織の Profile: 管理者 (Owner/Admin は同じ表示) */
  "org-admin": { viewer: { canManage: true, orgRole: "ADMIN", orgName: "ShuttlePub Team" }, items: multi, writeFault: null, suspended: false },
  /** 組織の Profile: メンバー (閲覧のみ) */
  "org-member": { viewer: { canManage: false, orgRole: "MEMBER", orgName: "ShuttlePub Team" }, items: [...multi, galleryOld, reader], writeFault: null, suspended: false },
  /** 結果 gone: 開いている間に別の場所で解除されていた (次の書き込みが 409。一覧を取り直して帯) */
  gone: { viewer: owner, items: multi, writeFault: "already_unlinked", suspended: false },
  /** 結果: 保存できなかった (次の書き込みが一時障害。再試行で成功) */
  "save-fail": { viewer: owner, items: multi, writeFault: "unavailable", suspended: false },
  /** 結果: 一覧の初回の取得が失敗する (次の取得が一時障害。「再試行」で読める) */
  "load-fail": { viewer: owner, items: multi, writeFault: null, readFault: "unavailable", suspended: false },
} as const satisfies Record<string, MockLinksScenarioState>;

export type LinksScenarioName = keyof typeof LINKS_SCENARIOS;

export function isLinksScenario(name: unknown): name is LinksScenarioName {
  return typeof name === "string" && Object.hasOwn(LINKS_SCENARIOS, name);
}
