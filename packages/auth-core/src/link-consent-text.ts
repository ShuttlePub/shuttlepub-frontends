/**
 * Emumet 連携同意 (フロー A) の画面文言。`TRANSLATIONS[lang].linkConsent` として公開する唯一の定義。
 * 非公開トグルの 3 つの文言 (includePrivate / includePrivateTerm / includePrivateHelp) もここだけで定義し、
 * 試験と visual の期待値もこの定数を参照する (同じ文字列を他の場所に書かない)。
 * `{service}` `{host}` `{name}` `{n}` は `formatText` で置換する。
 */
export type LinkConsentText = {
  readonly appName: string;
  readonly connectTitle: string;
  readonly chooseTitle: string;
  readonly confirmTitle: string;
  readonly stepNames: readonly [string, string, string];
  readonly stepLabel: string;
  readonly stepSkipped: string;
  readonly requestIntro: string;
  readonly officialLabel: string;
  readonly officialShort: string;
  readonly switchAccount: string;
  readonly chooseProfile: string;
  readonly next: string;
  readonly back: string;
  readonly cancel: string;
  readonly allow: string;
  readonly continueWithProfile: string;
  readonly personal: string;
  readonly organization: string;
  readonly roleTitle: string;
  readonly roleOwner: string;
  readonly roleAdmin: string;
  readonly roleMember: string;
  readonly linkedSame: string;
  readonly linkedSameTitle: string;
  readonly linkedOtherTitle: string;
  readonly noPermission: string;
  readonly ownerAdminOnly: string;
  readonly profileUnavailable: string;
  readonly hiddenSome: string;
  readonly hiddenAll: string;
  readonly noProfiles: string;
  readonly noSelectable: string;
  readonly createProfile: string;
  readonly returnHint: string;
  readonly permSignName: string;
  readonly permSignDesc: string;
  readonly permReceiveName: string;
  readonly permReceiveDesc: string;
  readonly permCollectionName: string;
  readonly permCollectionDesc: string;
  readonly permCollectionMore: string;
  readonly details: string;
  readonly includePrivate: string;
  readonly includePrivateTerm: string;
  readonly followersOnly: string;
  readonly includePrivateOptional: string;
  readonly includePrivateHelp: string;
  readonly requiredMark: string;
  readonly moveFrom: string;
  readonly footUnlink: string;
  readonly pairTo: string;
  readonly okTitle: string;
  readonly okSkipTitle: string;
  readonly denyTitle: string;
  readonly expiredTitle: string;
  readonly expiredBody: string;
  readonly backToClient: string;
  readonly originFallback: string;
  readonly homeShort: string;
  readonly home: string;
  readonly returningTo: string;
  readonly returning: string;
  readonly failTitle: string;
  readonly failBody: string;
  readonly restartTitle: string;
  readonly restartBody: string;
  readonly outageBanner: string;
  readonly retry: string;
  readonly committedTitle: string;
  readonly committedBody: string;
  readonly movedBanner: string;
  readonly jsRequired: string;
};

const ja: LinkConsentText = {
  appName: "Emumet",
  connectTitle: "サービスとの連携",
  chooseTitle: "Profile を選ぶ",
  confirmTitle: "許可の確認",
  stepNames: ["接続先の確認", "Profile を選ぶ", "許可の確認"],
  stepLabel: "手順 {n}/3: {name}",
  stepSkipped: " (許可の確認は省略)",
  requestIntro: "Profile 1 つに次の許可を求めています",
  officialLabel: "公式サービス",
  officialShort: "公式",
  switchAccount: "別のアカウントでログイン",
  chooseProfile: "Profile を選ぶ",
  next: "次へ",
  back: "戻る",
  cancel: "キャンセル",
  allow: "許可する",
  continueWithProfile: "この Profile で続ける",
  personal: "個人",
  organization: "組織",
  roleTitle: "この組織でのあなたの役割",
  roleOwner: "オーナー",
  roleAdmin: "管理者",
  roleMember: "メンバー",
  linkedSame: "連携済み",
  linkedSameTitle: "{service} と連携済み",
  linkedOtherTitle: "{host} と連携中 (選ぶとコレクションを移します)",
  noPermission: "権限なし",
  ownerAdminOnly: "Owner/Admin のみ",
  profileUnavailable: "利用できません",
  hiddenSome: "ほか {n} 件は選べません",
  hiddenAll: "{n} 件は選べません",
  noProfiles: "Profile がありません",
  noSelectable: "選べる Profile がありません",
  createProfile: "Profile を作成",
  returnHint: "作成後はこの画面に戻り、一覧に表示されます",
  permSignName: "署名",
  permSignDesc: "{service} がこの Profile として投稿・反応・削除できます",
  permReceiveName: "受け取り",
  permReceiveDesc: "この Profile 宛ての投稿や反応を {service} に届けます",
  permCollectionName: "コレクション",
  permCollectionDesc: "投稿一覧の参照先を {service} にします",
  permCollectionMore: "Profile ごとに 1 つのサービスだけが持てます。投稿一覧 (outbox) には、このサービスで書いた投稿が並びます。",
  details: "詳細",
  includePrivate: "{term}も受け取る",
  includePrivateTerm: "非公開",
  followersOnly: "フォロワー限定",
  includePrivateOptional: "任意",
  includePrivateHelp: "DM とフォロワー限定の投稿",
  requiredMark: "必須",
  moveFrom: "{host} から移す",
  footUnlink: "あとで解除できます",
  pairTo: "へ連携",
  okTitle: "連携しました",
  okSkipTitle: "連携済みの Profile で続けます",
  denyTitle: "連携を中止しました",
  expiredTitle: "期限切れです",
  expiredBody: "{place}からやり直してください",
  backToClient: "{place}に戻る",
  originFallback: "元のサイト",
  homeShort: "ホームへ",
  home: "Emumet のホームへ",
  returningTo: "{service} に戻っています…",
  returning: "元のサイトに戻っています…",
  failTitle: "連携できませんでした",
  failBody: "{place}からやり直してください",
  restartTitle: "{place}からやり直してください",
  restartBody: "連携は保存済みです",
  outageBanner: "一時的な障害で連携できませんでした",
  retry: "再試行",
  committedTitle: "すでに Profile が選ばれています",
  committedBody: "「{name}」と連携されています",
  movedBanner: "「{name}」は別のサービスと連携されました。移す場合はもう一度選んでください",
  jsRequired: "この画面の操作には JavaScript が必要です",
};

const en: LinkConsentText = {
  appName: "Emumet",
  connectTitle: "Connect a service",
  chooseTitle: "Choose a profile",
  confirmTitle: "Review permissions",
  stepNames: ["Check the service", "Choose a profile", "Review permissions"],
  stepLabel: "Step {n}/3: {name}",
  stepSkipped: " (review skipped)",
  requestIntro: "Requesting these permissions for one profile",
  officialLabel: "Official service",
  officialShort: "Official",
  switchAccount: "Sign in with another account",
  chooseProfile: "Choose a profile",
  next: "Next",
  back: "Back",
  cancel: "Cancel",
  allow: "Allow",
  continueWithProfile: "Continue with this profile",
  personal: "Personal",
  organization: "Organization",
  roleTitle: "Your role in this organization",
  roleOwner: "Owner",
  roleAdmin: "Admin",
  roleMember: "Member",
  linkedSame: "Connected",
  linkedSameTitle: "Connected to {service}",
  linkedOtherTitle: "Connected to {host} (choosing this moves the collection)",
  noPermission: "No permission",
  ownerAdminOnly: "Owner/Admin only",
  profileUnavailable: "Unavailable",
  hiddenSome: "{n} more cannot be chosen",
  hiddenAll: "{n} cannot be chosen",
  noProfiles: "No profiles",
  noSelectable: "No profile can be chosen",
  createProfile: "Create a profile",
  returnHint: "After creating one you return here and it appears in the list",
  permSignName: "Signing",
  permSignDesc: "{service} can post, react and delete as this profile",
  permReceiveName: "Receiving",
  permReceiveDesc: "Delivers posts and reactions addressed to this profile to {service}",
  permCollectionName: "Collection",
  permCollectionDesc: "Makes {service} the source of this profile's post list",
  permCollectionMore: "Only one service per profile can hold it. The post list (outbox) shows posts written on that service.",
  details: "Details",
  includePrivate: "Also receive {term} posts",
  includePrivateTerm: "private",
  followersOnly: "Followers only",
  includePrivateOptional: "Optional",
  includePrivateHelp: "DMs and followers-only posts",
  requiredMark: "Required",
  moveFrom: "Move from {host}",
  footUnlink: "You can disconnect later",
  pairTo: "connects to",
  okTitle: "Connected",
  okSkipTitle: "Continuing with the connected profile",
  denyTitle: "Connection cancelled",
  expiredTitle: "Expired",
  expiredBody: "Start again from {place}",
  backToClient: "Back to {place}",
  originFallback: "the original site",
  homeShort: "Home",
  home: "Go to Emumet home",
  returningTo: "Returning to {service}…",
  returning: "Returning to the original site…",
  failTitle: "Could not connect",
  failBody: "Start again from {place}",
  restartTitle: "Start again from {place}",
  restartBody: "Your connection is saved",
  outageBanner: "A temporary problem prevented the connection",
  retry: "Retry",
  committedTitle: "A profile has already been chosen",
  committedBody: "Connected with \"{name}\"",
  movedBanner: "\"{name}\" was connected to another service. Choose it again if you want to move it",
  jsRequired: "This screen needs JavaScript",
};

export const LINK_CONSENT_TEXT = { ja, en } as const satisfies Record<"ja" | "en", LinkConsentText>;

/** `{key}` を値で置換する。値は置換後の文字列として返し、エスケープは呼び出し側が行う。 */
export function formatText(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = values[key];
    return value === undefined ? match : String(value);
  });
}

/**
 * `{place}` に入れる戻り先の言い方。名前があれば名前 (ja は後ろに空白)、なければ `originFallback`。
 * view・試験・visual・E2E は `{place}` をこの関数だけで作る。
 */
export function placeText(language: keyof typeof LINK_CONSENT_TEXT, name: string | null | undefined): string {
  const trimmed = name?.trim() ?? "";
  if (trimmed === "") return LINK_CONSENT_TEXT[language].originFallback;
  return language === "ja" ? `${trimmed} ` : trimmed;
}
