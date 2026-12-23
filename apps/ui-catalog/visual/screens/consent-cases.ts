import { LINK_CONSENT_TEXT, formatText, placeText } from "../../../../packages/auth-core/src/link-consent-text.ts";

/**
 * Emumet 連携同意 (フロー A) の visual case。同意画面は emumet-web の BFF (packages/auth-bun) が返す素の HTML なので、
 * SPA の `main#app` や `/auth/session` を待たず、mock 専用 `POST /__mock/consent/scenario` で fixture と POST の
 * 振る舞いを選んでから `/oauth2/consent?consent_challenge=…` を開き、操作 (steps) で状態に到達する。
 * 期待する表示 (`expect`) は翻訳表 (auth-core の LINK_CONSENT_TEXT.ja) の定数から作る。
 * 非公開トグルの文言 (includePrivate / includePrivateTerm / includePrivateHelp) もその定数を参照し、ここには書かない。
 * `{place}` を含む文言は placeText で整形してから期待値にする。
 * `requires: "emumet-link-consent-v9"` の case は、main の mock・view にない fixture・振る舞い・手順・文言を使う (baseline では撮らない)。
 */
const T = LINK_CONSENT_TEXT.ja;

export const CONSENT_PATH = "/oauth2/consent?consent_challenge=visual-challenge";

/**
 * 画面での操作。`pick:` は Profile、`seal`・`why`・`fold`・`details` は補足の開閉、`submit` は確認の「許可」、`submit-continue` は確認を省略する再同意の「続ける」。
 * `private-term` は語を押して説明を開く、`private-focus` はスイッチから Tab で語へ (キーボードのフォーカスで開く)、
 * `retry` は結果カードの「再試行」、`drop-list` は表示用の一覧 (list_data) を消す (一覧なしの障害画面に届くため)。
 */
export type ConsentStep =
  | "to-s2"
  | "to-s3"
  | `pick:${string}`
  | "seal"
  | "why"
  | "fold"
  | "details"
  | "submit"
  | "deny"
  | "submit-continue"
  | "private-term"
  | "private-focus"
  | "retry"
  | "drop-list";

export type ConsentScenario = {
  readonly fixture?: string;
  readonly get?: string;
  readonly post?: string;
};

export type ConsentCase = {
  readonly id: string;
  readonly scenario: ConsentScenario;
  readonly steps: readonly ConsentStep[];
  /** 最後に見えているはずの文言 (翻訳表の定数) */
  readonly expect: string;
  /** 省略すると `emumet-link-consent`。main にないものを使う case は v9 を指定する */
  readonly requires?: "emumet-link-consent-v9";
};

const opened = (name: string): string => formatText(T.committedBody, { name });
const withPlace = (template: string, name: string | null): string => formatText(template, { place: placeText("ja", name) });
const LONG_NAME = "Rat Town Community Bulletin Board and Archive Service";

export const CONSENT_CASES = [
  { id: "link-consent-connect", scenario: { fixture: "e1" }, steps: [], expect: T.connectTitle },
  { id: "link-consent-connect-official", scenario: { fixture: "official" }, steps: ["seal"], expect: T.officialShort },
  { id: "link-consent-choose-initial", scenario: { fixture: "e1" }, steps: ["to-s2"], expect: T.chooseTitle },
  { id: "link-consent-choose-five", scenario: { fixture: "five" }, steps: ["to-s2"], expect: T.chooseTitle },
  { id: "link-consent-choose-fold-closed", scenario: { fixture: "many" }, steps: ["to-s2"], expect: formatText(T.hiddenSome, { n: 2 }) },
  { id: "link-consent-choose-fold-open", scenario: { fixture: "many" }, steps: ["to-s2", "fold"], expect: T.ownerAdminOnly },
  { id: "link-consent-choose-same", scenario: { fixture: "e3" }, steps: ["to-s2"], expect: T.continueWithProfile },
  { id: "link-consent-choose-same-other", scenario: { fixture: "e4" }, steps: ["to-s2"], expect: T.linkedSame },
  { id: "link-consent-choose-other", scenario: { fixture: "e2" }, steps: ["to-s2"], expect: T.chooseTitle },
  { id: "link-consent-choose-locked", scenario: { fixture: "e7" }, steps: ["to-s2", "why"], expect: T.ownerAdminOnly },
  { id: "link-consent-choose-empty", scenario: { fixture: "empty" }, steps: ["to-s2"], expect: T.noProfiles },
  { id: "link-consent-choose-blocked", scenario: { fixture: "blocked" }, steps: ["to-s2"], expect: T.noSelectable },
  { id: "link-consent-confirm-new", scenario: { fixture: "e1" }, steps: ["to-s2", "to-s3"], expect: T.confirmTitle },
  { id: "link-consent-confirm-move", scenario: { fixture: "e2" }, steps: ["to-s2", "to-s3"], expect: formatText(T.moveFrom, { host: "shuttle-x.example" }) },
  { id: "link-consent-confirm-move-back", scenario: { fixture: "e4" }, steps: ["to-s2", "to-s3"], expect: T.confirmTitle },
  { id: "link-consent-confirm-reattach", scenario: { fixture: "e5" }, steps: ["to-s2", "to-s3"], expect: T.confirmTitle },
  { id: "link-consent-confirm-org", scenario: { fixture: "org" }, steps: ["to-s2", "pick:p_d", "to-s3"], expect: "ShuttlePub Team" },
  { id: "link-consent-confirm-detail", scenario: { fixture: "e1" }, steps: ["to-s2", "to-s3", "private-term"], expect: T.includePrivateHelp, requires: "emumet-link-consent-v9" },
  { id: "link-consent-result-success", scenario: { fixture: "e1" }, steps: ["to-s2", "to-s3", "submit"], expect: T.okTitle },
  { id: "link-consent-result-skip-e3", scenario: { fixture: "e3" }, steps: ["to-s2", "submit-continue"], expect: T.okSkipTitle },
  { id: "link-consent-result-skip-e6", scenario: { fixture: "e6" }, steps: ["to-s2", "submit-continue"], expect: T.okSkipTitle },
  { id: "link-consent-result-deny", scenario: { fixture: "e1" }, steps: ["deny"], expect: T.denyTitle },
  { id: "link-consent-result-expired", scenario: { fixture: "e1", get: "expired" }, steps: [], expect: T.expiredTitle },
  { id: "link-consent-result-expired-home", scenario: { fixture: "e1", get: "expired-home" }, steps: [], expect: T.expiredTitle },
  { id: "link-consent-result-failed", scenario: { fixture: "e1", post: "forbidden" }, steps: ["to-s2", "to-s3", "submit"], expect: T.failTitle },
  { id: "link-consent-result-moved", scenario: { fixture: "five", post: "moved" }, steps: ["to-s2", "pick:p_b", "to-s3", "submit"], expect: formatText(T.movedBanner, { name: "turtton のイラスト" }) },
  { id: "link-consent-result-retry", scenario: { fixture: "five", post: "outage" }, steps: ["to-s2", "to-s3", "submit"], expect: T.outageBanner },
  { id: "link-consent-result-committed", scenario: { fixture: "e1", get: "committed" }, steps: [], expect: opened("turtton"), requires: "emumet-link-consent-v9" },
  { id: "link-consent-result-restart", scenario: { fixture: "e1", post: "restart" }, steps: ["to-s2", "to-s3", "submit"], expect: withPlace(T.restartTitle, "Rat Town"), requires: "emumet-link-consent-v9" },
  // モック v9 確定版 (MX): main と比べる case (期待値は両方の版にある文言) と、v9 だけで撮る case
  { id: "link-consent-connect-official-closed", scenario: { fixture: "official" }, steps: [], expect: T.connectTitle },
  { id: "link-consent-choose-reasons", scenario: { fixture: "reasons" }, steps: ["to-s2"], expect: T.profileUnavailable, requires: "emumet-link-consent-v9" },
  { id: "link-consent-choose-reasons-why", scenario: { fixture: "reasons" }, steps: ["to-s2", "why"], expect: T.ownerAdminOnly, requires: "emumet-link-consent-v9" },
  { id: "link-consent-choose-reasons-fold-closed", scenario: { fixture: "reasons-many" }, steps: ["to-s2"], expect: formatText(T.hiddenSome, { n: 3 }), requires: "emumet-link-consent-v9" },
  { id: "link-consent-choose-reasons-fold", scenario: { fixture: "reasons-many" }, steps: ["to-s2", "fold"], expect: T.profileUnavailable, requires: "emumet-link-consent-v9" },
  { id: "link-consent-choose-e5", scenario: { fixture: "e5" }, steps: ["to-s2"], expect: T.linkedSame },
  { id: "link-consent-choose-blocked-many", scenario: { fixture: "blocked-many" }, steps: ["to-s2"], expect: T.noSelectable, requires: "emumet-link-consent-v9" },
  { id: "link-consent-confirm-private-focus", scenario: { fixture: "e1" }, steps: ["to-s2", "to-s3", "private-focus"], expect: T.includePrivateHelp, requires: "emumet-link-consent-v9" },
  { id: "link-consent-confirm-no-private", scenario: { fixture: "no-private" }, steps: ["to-s2", "to-s3"], expect: T.confirmTitle },
  { id: "link-consent-result-resume-named", scenario: { fixture: "e1", post: "committed" }, steps: ["to-s2", "to-s3", "submit", "retry"], expect: T.okTitle },
  { id: "link-consent-result-resume-unnamed", scenario: { fixture: "e1", get: "committed", post: "success" }, steps: ["retry"], expect: T.okTitle },
  { id: "link-consent-result-expired-named", scenario: { fixture: "e1", post: "expired" }, steps: ["to-s2", "to-s3", "submit"], expect: T.expiredTitle },
  { id: "link-consent-result-failed-unnamed", scenario: { fixture: "e1", get: "forbidden" }, steps: [], expect: T.failTitle },
  { id: "link-consent-result-restart-unnamed", scenario: { fixture: "e1", get: "committed", post: "restart" }, steps: ["retry"], expect: withPlace(T.restartTitle, null), requires: "emumet-link-consent-v9" },
  { id: "link-consent-result-restart-home", scenario: { fixture: "e1", get: "committed", post: "restart-home" }, steps: ["retry"], expect: withPlace(T.restartTitle, null), requires: "emumet-link-consent-v9" },
  { id: "link-consent-result-outage-nolist", scenario: { fixture: "e1", post: "outage" }, steps: ["to-s2", "to-s3", "drop-list", "submit"], expect: T.outageBanner },
  { id: "link-consent-result-long-expired", scenario: { fixture: "long-name", post: "expired" }, steps: ["to-s2", "to-s3", "submit"], expect: T.expiredTitle, requires: "emumet-link-consent-v9" },
  { id: "link-consent-result-long-restart", scenario: { fixture: "long-name", post: "restart" }, steps: ["to-s2", "to-s3", "submit"], expect: withPlace(T.restartTitle, LONG_NAME), requires: "emumet-link-consent-v9" },
] as const satisfies readonly ConsentCase[];

export type ConsentCaseId = typeof CONSENT_CASES[number]["id"];
