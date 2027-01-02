-- | Profile の連携の管理 (フロー B、モック B v3) の画面: 一覧 (b1)・連携先の詳細 (b3)・解除の確認 (b5)・トースト。
-- | URL は変えず、LinksModel の screen で切り替える。権限・可否・再連携の表示はサーバーの値 (viewer・status・
-- | relinkAvailable・privateRequested・permissions・collection) だけで描き分け、ここでは再計算しない。
-- | モックで title だけだった補足は、タップ・クリック・キーボードで開閉する短い表示にする (aria-expanded・aria-controls)。
module App.View.Links
  ( orgLine
  , suspendedBand
  , linksSection
  , detailScreen
  , toastView
  , chevronIcon
  , Icon(..)
  , icon
  ) where

import Prelude

import App.Links.Text as Text
import App.Links.Types (Fetching(..), Link, LinkStatus(..), LinksData, LinksModel, LinksMsg(..), Notice(..), OrgRole(..), Pending(..), Screen(..), ToastKind(..), backButtonId, findLink, headingId, isNoteOpen, isPending, rowButtonId)
import App.Message (Message(..))
import Data.Array (filter, length, null)
import Data.Array as Array
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String.CodeUnits (take)
import Data.String.Common (toUpper)
import Data.String.Pattern (Pattern(..))
import Data.String (stripPrefix)
import Flame (Html)
import Flame.Types (NodeData)
import Flame.Html.Attribute as HA
import Flame.Html.Element as HE
import ShuttlePub.UI.Theme as T

-- ---------------------------------------------------------------------------
-- 部品
-- ---------------------------------------------------------------------------

attr :: String -> String -> NodeData Message
attr = HA.createAttribute

links :: LinksMsg -> Message
links = Links

-- | アイコンの path (塗りの部分は filled)
type Shape = { d :: String, filled :: Boolean }

line :: String -> Shape
line d = { d, filled: false }

-- | 円は path で描く (Flame の svg 要素を path に揃える)
circle :: Number -> Number -> Number -> Shape
circle cx cy r = line ("M" <> show (cx - r) <> " " <> show cy <> "a" <> show r <> " " <> show r <> " 0 1 0 " <> show (2.0 * r) <> " 0a" <> show r <> " " <> show r <> " 0 1 0 " <> show (-2.0 * r) <> " 0")

data Icon
  = ISign
  | IInbox
  | ILayers
  | ILink
  | ILock
  | ICheck
  | IX
  | IAlert
  | IUser
  | IBuilding
  | IArrow
  | IBack
  | IExt
  | IInfo
  | IRefresh
  | IRole
  | IEyeOff
  | IMinus
  | IGlobe
  | IUndo
  | IMail
  | IBan
  | ITrash
  | IUnlink
  | IChevR
  | IChev
  | ICal
  | IFile
  | IEye
  | IPause
  | ILockUsers
  | IList
  | IPhone
  | IClock
  | IFingerprint
  | IShield
  | IPlus

shapes :: Icon -> Array Shape
shapes = case _ of
  ISign -> [ line "M12 20h9", line "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" ]
  IInbox -> [ line "M22 12h-6l-2 3h-4l-2-3H2", line "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" ]
  ILayers -> [ line "m12 2 10 5-10 5L2 7z", line "m2 17 10 5 10-5", line "m2 12 10 5 10-5" ]
  ILink -> [ line "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", line "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" ]
  ILock -> [ line "M6 11h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z", line "M8 11V7a4 4 0 0 1 8 0v4" ]
  ICheck -> [ line "M20 6 9 17l-5-5" ]
  IX -> [ line "M18 6 6 18M6 6l12 12" ]
  IAlert -> [ line "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", line "M12 9v4M12 17h.01" ]
  IUser -> [ circle 12.0 8.0 4.0, line "M4 21a8 8 0 0 1 16 0" ]
  IBuilding -> [ line "M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", line "M9 22v-4h6v4M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01" ]
  IArrow -> [ line "M5 12h14M13 6l6 6-6 6" ]
  IBack -> [ line "M19 12H5M11 18l-6-6 6-6" ]
  IExt -> [ line "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" ]
  IInfo -> [ circle 12.0 12.0 9.0, line "M12 16v-4M12 8h.01" ]
  IRefresh -> [ line "M21 12a9 9 0 1 1-3-6.7L21 8", line "M21 3v5h-5" ]
  IRole -> [ line "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" ]
  IEyeOff -> [ line "M9.9 4.2A10 10 0 0 1 12 4c7 0 10 8 10 8a13 13 0 0 1-1.7 2.7M6.6 6.6A13 13 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.4-1.6", line "m2 2 20 20", line "M9.9 9.9a3 3 0 0 0 4.2 4.2" ]
  IMinus -> [ circle 12.0 12.0 9.0, line "M8 12h8" ]
  IGlobe -> [ circle 12.0 12.0 9.0, line "M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" ]
  IUndo -> [ line "M9 14 4 9l5-5", line "M4 9h11a5 5 0 0 1 0 10h-3" ]
  IMail -> [ line "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", line "m3 7 9 6 9-6" ]
  IBan -> [ circle 12.0 12.0 9.0, line "m5.6 5.6 12.8 12.8" ]
  ITrash -> [ line "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" ]
  IUnlink -> [ line "M18.8 12.3 20.5 10.6a5 5 0 0 0-7.1-7.1l-1.7 1.7M5.2 11.7 3.5 13.4a5 5 0 0 0 7.1 7.1l1.7-1.7M8 2v3M2 8h3M16 22v-3M22 16h-3" ]
  IChevR -> [ line "m9 6 6 6-6 6" ]
  IChev -> [ line "m6 9 6 6 6-6" ]
  ICal -> [ line "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", line "M16 2v4M8 2v4M3 10h18" ]
  IFile -> [ line "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z", line "M14 3v6h6" ]
  IEye -> [ line "M2 12s3-8 10-8 10 8 10 8-3 8-10 8S2 12 2 12z", circle 12.0 12.0 3.0 ]
  IPause -> [ circle 12.0 12.0 9.0, line "M10 9v6M14 9v6" ]
  IList -> [ line "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" ]
  IPhone -> [ line "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z", line "M11 18h2" ]
  IClock -> [ circle 12.0 12.0 9.0, line "M12 7v5l3 2" ]
  IFingerprint -> [ line "M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4", line "M14 13.12c0 2.38 0 6.38-1 8.88", line "M17.29 21.02c.12-.6.43-2.3.5-3.02", line "M2 12a10 10 0 0 1 18-6", line "M2 16h.01", line "M21.8 16c.2-2 .131-5.354 0-6", line "M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2", line "M8.65 22c.21-.66.45-1.32.57-2", line "M9 6.8a6 6 0 0 1 9 5.2v2" ]
  IShield -> [ line "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" ]
  IPlus -> [ line "M5 12h14", line "M12 5v14" ]
  -- フォロワー限定: 人の形 + 塗りの錠 (16px 以上で判別できる形)
  ILockUsers ->
    [ circle 8.0 7.5 3.5
    , line "M1.5 20.5a6.5 6.5 0 0 1 11-4.7"
    , { d: "M14.6 14h6.3a1.6 1.6 0 0 1 1.6 1.6v4.3a1.6 1.6 0 0 1-1.6 1.6h-6.3a1.6 1.6 0 0 1-1.6-1.6v-4.3a1.6 1.6 0 0 1 1.6-1.6z", filled: true }
    , line "M15.2 14v-1.6a2.55 2.55 0 0 1 5.1 0V14"
    ]

-- | 装飾のアイコン (読み上げない)。size は Tailwind の幅・高さのクラス
icon :: String -> Icon -> Html Message
icon size i =
  HE.svg
    [ HA.viewBox "0 0 24 24"
    , HA.class' (size <> " shrink-0")
    , HA.fill "none"
    , HA.stroke "currentColor"
    , HA.strokeWidth "1.8"
    , HA.strokeLinecap "round"
    , HA.strokeLinejoin "round"
    , attr "aria-hidden" "true"
    ]
    (map shape (shapes i))
  where
  shape s =
    if s.filled then HE.path [ HA.d s.d, HA.fill "currentColor", HA.stroke "none" ] []
    else HE.path [ HA.d s.d ] []

-- | 意味を持つアイコン (読み上げる名前と、マウスで見える名前)
labelled :: String -> String -> Icon -> Html Message
labelled cls label i = HE.span [ HA.class' ("inline-flex " <> cls), attr "role" "img", attr "aria-label" label, HA.title label ] [ icon "w-4 h-4" i ]

s14 :: String
s14 = "w-3.5 h-3.5"

s16 :: String
s16 = "w-4 h-4"

-- | 開閉する行の下向きの山形 (Profile 詳細の畳んだ欄でも使う)
chevronIcon :: Html Message
chevronIcon = icon s14 IChev

-- | 連携日・解除日はモック B v3 どおり ISO の日付 (例 2026-11-02)。時刻は出さない
linkDate :: String -> String
linkDate = take 10

-- | 外部リンクの控えめな印
extMark :: Html Message
extMark = HE.span [ HA.class' "inline-flex ml-0.5 opacity-55" ] [ icon "w-2.5 h-2.5" IExt ]

-- | 公式の印 (塗りの丸に ✓)
sealSvg :: Html Message
sealSvg =
  HE.svg [ HA.viewBox "0 0 24 24", HA.class' "w-4 h-4 shrink-0", attr "aria-hidden" "true" ]
    [ HE.path [ HA.class' "fill-info", HA.d "M12 1.8l2.6 1.9 3.2-.1 1 3.1 2.6 1.9-1 3.1 1 3.1-2.6 1.9-1 3.1-3.2-.1L12 22.2l-2.6-1.9-3.2.1-1-3.1-2.6-1.9 1-3.1-1-3.1 2.6-1.9 1-3.1 3.2.1z" ] []
    , HE.path [ HA.class' "stroke-bg-secondary", HA.d "m8.2 12.2 2.6 2.6 5-5.2", HA.fill "none", HA.strokeWidth "2.4", HA.strokeLinecap "round", HA.strokeLinejoin "round" ] []
    ]

sealStatic :: Link -> Html Message
sealStatic link =
  if link.official then HE.span [ HA.class' "inline-flex", attr "role" "img", attr "aria-label" Text.official, HA.title Text.official ] [ sealSvg ]
  else none

-- | サービス名 (同意時の snapshot が無い旧い連携は origin のホスト名)
nameOf :: Link -> String
nameOf link = fromMaybe (hostOf link.origin) link.serviceName

hostOf :: String -> String
hostOf origin = case stripPrefix (Pattern "https://") origin of
  Just host -> host
  Nothing -> fromMaybe origin (stripPrefix (Pattern "http://") origin)

initialOf :: Link -> String
initialOf link = toUpper (take 1 (nameOf link))

svcIcon :: Boolean -> Link -> Html Message
svcIcon small link =
  HE.div
    [ HA.class' ((if small then "w-7 h-7 text-[13px] rounded-lg" else "w-10 h-10 text-[17px] " <> T.roundedTheme) <> " shrink-0 flex items-center justify-center font-bold border bg-bg-primary " <> T.borderTheme <> " " <> T.textHeading <> dimIcon)
    , attr "aria-hidden" "true"
    ]
    [ HE.text (initialOf link) ]
  where
  dimIcon = if link.status /= Active then " opacity-55" else ""

-- | ドメインの表示。どこでもクリックでそのサービスを別タブで開く
domainLink :: String -> String -> Html Message
domainLink name origin =
  HE.a
    [ HA.href origin
    , attr "target" "_blank"
    , attr "rel" "noopener noreferrer"
    , HA.title (Text.openService name)
    , HA.class' ("relative z-[1] inline-flex items-center max-w-full font-mono text-xs " <> T.textMuted <> " hover:text-accent hover:underline")
    ]
    [ HE.span [ HA.class' "truncate min-w-0" ] [ HE.text (hostOf origin) ]
    , HE.span [ HA.class' "sr-only" ] [ HE.text Text.opensInNewTab ]
    , extMark
    ]

-- | 「再連携 ↗」「変更 ↗」の行き先: その連携の connect_url、無ければサービスのトップ (origin)
connectTarget :: Link -> String
connectTarget link = fromMaybe link.origin link.connectUrl

smallButton :: String
smallButton = "inline-flex items-center justify-center gap-1 px-[9px] py-1 text-xs font-medium border " <> T.borderTheme <> " " <> T.roundedTheme <> " " <> T.textPrimary <> " hover:bg-bg-primary"

extButton :: String -> Maybe Icon -> String -> String -> Html Message
extButton href mbIcon label title =
  HE.a
    [ HA.href href
    , attr "target" "_blank"
    , attr "rel" "noopener noreferrer"
    , HA.title title
    , HA.class' ("relative z-[1] shrink-0 no-underline " <> smallButton)
    ]
    ( maybe [] (\i -> [ icon s14 i ]) mbIcon
        <> [ HE.text label, HE.span [ HA.class' "sr-only" ] [ HE.text Text.opensInNewTab ], extMark ]
    )

-- | タップ・クリック・キーボードで開閉する補足 (モックで title だけだったもの)。トリガーと開いた表示を aria で対応づける
noteTrigger :: LinksModel -> String -> String -> String -> Array (Html Message) -> Html Message
noteTrigger m key label cls children =
  HE.button
    [ HA.type' "button"
    , HA.class' ("inline-flex items-center justify-center gap-1 min-w-6 min-h-6 rounded-lg cursor-pointer hover:bg-bg-primary " <> cls)
    , attr "aria-expanded" (if isNoteOpen key m then "true" else "false")
    , attr "aria-controls" (noteId key)
    , attr "aria-label" label
    , HA.title label
    , attr "data-note-trigger" key
    , HA.onClick (links (ToggleNote key))
    ]
    children

noteId :: String -> String
noteId key = "links-note-" <> key

-- | 開いた補足 (閉じている間も要素は残し、hidden にする。aria-controls の参照先を保つ)
noteText :: LinksModel -> String -> String -> String -> Html Message
noteText m key cls text =
  HE.span
    ( [ HA.id (noteId key), HA.class' ("basis-full text-xs " <> T.textSecondary <> " " <> cls) ]
        <> if isNoteOpen key m then [] else [ HA.hidden true ]
    )
    [ HE.text text ]

infoTrigger :: LinksModel -> String -> String -> Html Message
infoTrigger m key label = noteTrigger m key label T.textMuted [ icon s14 IInfo ]

noteBox :: String -> String
noteBox tone = "flex flex-wrap items-center gap-2 px-2 py-1.5 border text-xs " <> T.roundedTheme <> " " <> tone

alertTone :: String
alertTone = "border-warning/45 text-warning bg-warning/[0.06]"

errorTone :: String
errorTone = "border-error/45 text-error bg-error/[0.08]"

-- ---------------------------------------------------------------------------
-- Profile のヘッダーに足すもの (組織の役割・停止中の帯)
-- ---------------------------------------------------------------------------

roleText :: OrgRole -> String
roleText = case _ of
  RoleMember -> Text.roleMember
  -- owner は admin と同じ表示
  _ -> Text.roleAdmin

-- | 組織の Profile での組織名 (viewer.org_name) と見る人の役割 (viewer.org_role)。個人の Profile (null) と未取得では出さない
orgLine :: LinksModel -> Html Message
orgLine m = case m.linksData >>= _.viewer.orgRole of
  Just role ->
    HE.div [ HA.class' "mt-0.5 flex items-center gap-1 text-xs text-info", attr "data-testid" "links-org-role" ]
      ( [ labelled "" Text.orgLabel IBuilding ]
          <> maybe [] (\orgName -> [ HE.text orgName ]) (m.linksData >>= _.viewer.orgName)
          <>
            [ HE.span [ HA.class' ("inline-flex items-center gap-1 px-1.5 border rounded-full text-text-secondary " <> T.borderTheme) ]
                [ icon s14 IRole
                , HE.span [ HA.class' "sr-only" ] [ HE.text (Text.roleLabel <> ": ") ]
                , HE.text (roleText role)
                ]
            ]
      )
  Nothing -> HE.div [ HA.class' "hidden" ] []

-- | Profile の停止中 (所有者の BAN を含む) の帯。行は薄くするが、操作はできる
suspendedBand :: Boolean -> LinksModel -> Html Message
suspendedBand suspended m =
  if suspended then
    HE.div [ HA.class' ("mx-3.5 mb-2.5 " <> noteBox errorTone), attr "data-testid" "links-suspended" ]
      [ icon s14 IBan
      , HE.span [ HA.class' "flex-1 min-w-[8em]" ] [ HE.text Text.profileSuspended ]
      , noteTrigger m "suspended" Text.profileSuspendedLabel "" [ icon s16 IPause ]
      , noteText m "suspended" "" Text.profileSuspendedNote
      ]
  else HE.div [ HA.class' "hidden" ] []

-- ---------------------------------------------------------------------------
-- b1 一覧 (Profile 詳細の中の節)
-- ---------------------------------------------------------------------------

isMember :: LinksData -> Boolean
isMember d = d.viewer.orgRole == Just RoleMember && not d.viewer.canManage

-- | Member の「閲覧のみ」。タップで理由を開く
readOnlyChip :: LinksModel -> LinksData -> Array (Html Message)
readOnlyChip m d =
  if isMember d then
    [ noteTrigger m "readonly" Text.readOnlyLabel ("px-1.5 border rounded-full " <> T.borderTheme <> " " <> T.textMuted) [ icon s14 IEye, icon s14 ILock ]
    , noteText m "readonly" "order-last" Text.ownerAdminOnly
    ]
  else []

linksSection :: Boolean -> LinksModel -> Html Message
linksSection suspended m =
  HE.section [ HA.class' (T.surface <> " p-3 sm:p-4"), attr "aria-labelledby" headingId, attr "data-testid" "links-section" ]
    ( [ HE.div [ HA.class' "flex flex-wrap items-center gap-1.5 mb-2" ]
          ( [ HE.h2 [ HA.id headingId, HA.tabindex (-1), HA.class' ("inline-flex items-center gap-1.5 text-lg font-semibold outline-none " <> T.textHeading) ]
                [ icon s16 ILink, HE.text Text.sectionTitle ]
            ]
              <> maybe [] (readOnlyChip m) m.linksData
          )
      ]
        <> case m.linksData of
          -- 取得前: 一覧は出さない。初回の取得の失敗は帯 (「再試行」と、focus / visible の取り直しで読めると一覧になる)
          Nothing -> if m.loadFailed then [ loadFailedBand m ] else []
          Just d -> listBody suspended m d
    )

-- | 一覧の初回の取得の失敗 (モック B v3 の解除失敗の帯と同じ部品)。取り直している間 (「再試行」・focus / visible) も帯を残し、
-- | ボタンを無効にして回転表示する。role="alert" は帯を出したときだけ読み上げられる (取り直しでは作り直さない)
loadFailedBand :: LinksModel -> Html Message
loadFailedBand m =
  let
    retrying = m.fetching == InFlight
  in
    HE.div [ HA.class' ("mb-1.5 " <> noteBox errorTone), attr "role" "alert", attr "data-testid" "links-load-failed" ]
      [ icon s14 IAlert
      , HE.span [ HA.class' "flex-1 min-w-[8em]" ] [ HE.text Text.loadFailed ]
      , HE.button [ HA.type' "button", HA.id "links-retry", HA.class' ("cursor-pointer disabled:opacity-45 " <> smallButton), HA.disabled retrying, attr "aria-busy" (if retrying then "true" else "false"), HA.onClick (links RefetchLinks) ]
          [ if retrying then HE.span [ HA.class' "inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent", attr "aria-hidden" "true" ] []
            else icon s14 IRefresh
          , HE.text Text.retry
          ]
      ]

listBody :: Boolean -> LinksModel -> LinksData -> Array (Html Message)
listBody suspended m d =
  let
    current = filter (\l -> l.status /= Unlinked) d.items
    gone = filter (\l -> l.status == Unlinked) d.items
    anyActive = Array.any (\l -> l.status == Active) d.items
  in
    if null d.items then [ notice m, emptyState ]
    else
      [ notice m
      , if anyActive && d.collection == Nothing then
          HE.div [ HA.class' ("mb-1.5 " <> noteBox alertTone) ] [ icon s14 ILayers, HE.span [ HA.class' "flex-1" ] [ HE.text Text.collectionEmpty ] ]
        else HE.div [ HA.class' "hidden" ] []
      , if null current then HE.div [ HA.class' ("flex items-center gap-1 px-0.5 py-1 text-xs " <> T.textMuted) ] [ icon s14 ILink, HE.text Text.noActiveLinks ]
        else HE.div [ HA.class' "space-y-1" ] (map (row suspended) current)
      , history suspended m gone
      , if null current then HE.div [ HA.class' "hidden" ] []
        else HE.div [ HA.class' ("flex items-center gap-1 mt-2 text-xs " <> T.textMuted) ] [ icon s14 IInfo, HE.text Text.startFromServices ]
      ]

notice :: LinksModel -> Html Message
notice m = case m.notice of
  Just NoticeAlreadyUnlinked ->
    HE.div [ HA.class' ("mb-1.5 " <> noteBox errorTone), attr "role" "alert", attr "data-testid" "links-notice" ]
      [ icon s14 IAlert, HE.span [ HA.class' "flex-1" ] [ HE.text Text.alreadyUnlinked ] ]
  Nothing -> HE.div [ HA.class' "hidden" ] []

emptyState :: Html Message
emptyState =
  HE.div [ HA.class' "text-center pt-2.5 pb-0.5" ]
    [ HE.div [ HA.class' ("w-10 h-10 mx-auto mb-1.5 rounded-full flex items-center justify-center border bg-bg-primary " <> T.borderTheme <> " " <> T.textMuted) ] [ icon "w-[22px] h-[22px]" ILink ]
    , HE.div [ HA.class' T.textSecondary ] [ HE.text Text.noLinks ]
    , HE.div [ HA.class' ("flex items-center justify-center gap-1 mt-1 text-xs " <> T.textMuted) ] [ icon s14 IInfo, HE.text Text.startFromServices ]
    ]

history :: Boolean -> LinksModel -> Array Link -> Html Message
history suspended m gone =
  if null gone then HE.div [ HA.class' "hidden" ] []
  else
    HE.div [ HA.class' ("flex flex-col gap-1 mt-1.5 px-2 py-1.5 border border-dashed text-xs " <> T.roundedTheme <> " " <> T.borderTheme <> " " <> T.textSecondary) ]
      [ HE.button
          [ HA.type' "button"
          , HA.class' "flex items-center gap-2 w-full text-left cursor-pointer"
          , attr "aria-expanded" (if m.historyOpen then "true" else "false")
          , attr "aria-controls" "links-history"
          , HA.onClick (links ToggleHistory)
          ]
          [ icon s14 IUnlink
          , HE.span [ HA.class' "flex-1 whitespace-nowrap" ] [ HE.text (Text.unlinkedCount (length gone)) ]
          , HE.span [ HA.class' (if m.historyOpen then "inline-flex rotate-180" else "inline-flex") ] [ icon s14 IChev ]
          ]
      , HE.div ([ HA.id "links-history", HA.class' "space-y-1" ] <> if m.historyOpen then [] else [ HA.hidden true ])
          (map (row suspended) gone)
      ]

row :: Boolean -> Link -> Html Message
row suspended link =
  let
    name = nameOf link
    gone = link.status == Unlinked
    tone = case link.status of
      Stopped -> " border-error/45 bg-bg-primary"
      Unlinked -> " border-dashed bg-transparent"
      Active -> " bg-bg-primary"
    dim = if suspended && not gone then " opacity-50" else ""
  in
    HE.div
      [ HA.class' ("relative flex items-center gap-2.5 w-full px-2 py-[7px] border hover:border-accent " <> T.roundedTheme <> " " <> T.borderTheme <> tone <> dim)
      , attr "data-link-row" link.id
      ]
      [ svcIcon true link
      , HE.span [ HA.class' "min-w-0 flex-1" ]
          [ HE.button
              [ HA.type' "button"
              , HA.id (rowButtonId link.id)
              , HA.class' "block max-w-full text-left cursor-pointer after:absolute after:inset-0 after:rounded-theme after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-accent/70"
              , attr "aria-label" (Text.details name)
              , HA.onClick (links (OpenDetail link.id))
              ]
              [ HE.span [ HA.class' ("inline-flex items-center gap-1 text-sm font-semibold " <> T.textHeading) ] [ HE.text name, sealStatic link ] ]
          , HE.span [ HA.class' "flex flex-wrap items-center gap-1.5 min-w-0" ]
              ( [ domainLink name link.origin ]
                  <> case gone, link.unlinkedAt of
                    true, Just at ->
                      [ HE.span [ HA.class' ("inline-flex items-center gap-[3px] whitespace-nowrap text-xs " <> T.textMuted) ]
                          [ icon s14 IUnlink, HE.span [ HA.class' "sr-only" ] [ HE.text (Text.unlinkedOnLabel <> ": ") ], HE.text (linkDate at) ]
                      ]
                    _, _ -> []
              )
          ]
      , if gone && link.relinkAvailable then extButton (connectTarget link) (Just IRefresh) Text.relink (Text.relinkTitle name)
        else none
      , permSet link
      , HE.span [ HA.class' ("inline-flex " <> T.textMuted) ] [ icon s14 IChevR ]
      ]

-- | 許可のアイコン列: 署名 / 受け取り / 非公開 (✉ と 👥🔒。オフと「要求なし」は同じ薄い斜線) / コレクション
permSet :: Link -> Html Message
permSet link = case link.status of
  Stopped ->
    HE.span [ HA.class' "inline-flex items-center gap-1 px-1.5 border rounded-full text-xs text-error border-error/45", HA.title Text.stoppedByOperator ]
      [ icon s14 IBan, HE.text Text.stoppedChip ]
  Unlinked -> none
  Active ->
    HE.span [ HA.class' "inline-flex gap-0.5 shrink-0" ]
      [ slot link.permissions.sign (labelled picClass Text.permSign ISign)
      , slot link.permissions.receive (labelled picClass Text.permReceive IInbox)
      , privatePair link.permissions.receivePrivate (Just (Text.permPrivate link.permissions.receivePrivate))
      , slot link.permissions.collection (labelled (picClass <> " bg-accent/18 text-accent") Text.permCollection ILayers)
      ]
  where
  picClass = "w-[22px] h-[22px] rounded-md items-center justify-center " <> T.textSecondary
  slot on html = if on then html else HE.span [ HA.class' "inline-flex w-[22px] h-[22px]", attr "aria-hidden" "true" ] []

-- | 非公開 (DM・フォロワー限定) の 2 アイコン。オフ (要求なしを含む) は薄くして斜線
privatePair :: Boolean -> Maybe String -> Html Message
privatePair on label =
  HE.span
    ( [ HA.class' ("relative inline-flex items-center gap-0.5 h-[22px] px-[3px] rounded-md " <> if on then T.textSecondary else T.textMuted <> " opacity-60 after:content-[''] after:absolute after:left-0.5 after:right-0.5 after:top-1/2 after:h-[1.5px] after:bg-current after:-rotate-[20deg]") ]
        <> case label of
          Just l -> [ attr "role" "img", attr "aria-label" l, HA.title l ]
          Nothing -> [ attr "aria-hidden" "true" ]
    )
    [ icon s16 IMail, icon s16 ILockUsers ]

-- ---------------------------------------------------------------------------
-- b3 連携先の詳細 (と b5 解除の確認)
-- ---------------------------------------------------------------------------

detailScreen :: LinksModel -> Html Message
detailScreen m = case m.linksData, m.screen of
  Just d, ScreenDetail id | Just link <- findLink id d -> HE.div_ [ detailCard m d link, HE.div [ HA.class' "hidden" ] [] ]
  Just d, ScreenConfirm id | Just link <- findLink id d -> HE.div_ [ detailCard m d link, confirmDialog m d link ]
  _, _ -> HE.div [ HA.class' "hidden" ] []

detailCard :: LinksModel -> LinksData -> Link -> Html Message
detailCard m d link =
  let
    name = nameOf link
    active = link.status == Active
    canEdit = d.viewer.canManage && active
  in
    HE.section [ HA.class' (T.surface <> " p-3 sm:p-3.5"), attr "aria-labelledby" "link-detail-title", attr "data-testid" "link-detail" ]
      [ HE.div [ HA.class' "flex flex-wrap items-center gap-2 mb-2 min-w-0" ]
          ( [ HE.button
                [ HA.type' "button"
                , HA.id backButtonId
                , HA.class' ("inline-flex items-center justify-center w-[26px] h-[26px] rounded-lg border border-transparent cursor-pointer hover:bg-bg-primary hover:border-border " <> T.textSecondary)
                , attr "aria-label" Text.back
                , HA.title Text.back
                , HA.onClick (links GoBack)
                ]
                [ icon s16 IBack ]
            , svcIcon false link
            , HE.div [ HA.class' "min-w-0 flex-1" ]
                [ HE.h1 [ HA.id "link-detail-title", HA.class' ("flex items-center gap-1 text-base font-semibold " <> T.textHeading) ] [ HE.text name, sealButton m link ]
                , HE.div_ [ domainLink name link.origin ]
                ]
            ]
              <> readOnlyChip m d
          )
      , banner m d link
      , HE.div [ HA.class' ("flex flex-wrap gap-2.5 text-xs " <> T.textMuted) ]
          [ HE.span [ HA.class' "inline-flex items-center gap-1" ]
              [ icon s14 ICal, HE.span [ HA.class' "sr-only" ] [ HE.text (Text.linkedOnLabel <> ": ") ], HE.text (linkDate link.linkedAt) ]
          , case d.viewer.orgName of
              Just orgName ->
                HE.span [ HA.class' "inline-flex items-center gap-1", attr "data-testid" "link-detail-org-name" ]
                  [ HE.span [ HA.class' "inline-flex", attr "role" "img", attr "aria-label" Text.orgLabel, HA.title Text.orgLabel ] [ icon s14 IBuilding ]
                  , HE.text orgName
                  ]
              Nothing -> HE.text ""
          ]
      , HE.div [ HA.class' "mt-2 space-y-1" ]
          [ permRow ISign Text.permSign (active && link.permissions.sign) (Text.signDesc name) []
          , permRow IInbox Text.permReceive (active && link.permissions.receive) (Text.receiveDesc name)
              (if active then [ privateSwitch m d link ] else [])
          , permRow ILayers Text.permCollection (active && link.permissions.collection) (Text.collectionDesc name)
              (if active && not link.permissions.collection then [ collectionTo d link ] else [])
          ]
      , if canEdit then
          HE.div [ HA.class' "mt-3 flex justify-end" ]
            [ HE.button
                [ HA.type' "button"
                , HA.id "link-unlink"
                , HA.class' ("inline-flex items-center justify-center gap-1.5 px-3 py-[7px] text-sm font-medium border cursor-pointer text-error border-error/50 hover:bg-error/10 disabled:opacity-45 disabled:cursor-not-allowed max-sm:flex-1 " <> T.roundedTheme)
                , HA.disabled (isPending m)
                , HA.onClick (links (OpenConfirm link.id))
                ]
                [ icon s14 IUnlink, HE.text Text.unlinkButton ]
            ]
        else HE.div [ HA.class' "hidden" ] []
      ]

-- | 公式の印 (タップで「公式」の文字を開く)
sealButton :: LinksModel -> Link -> Html Message
sealButton m link =
  if link.official then
    HE.button
      [ HA.type' "button"
      , HA.class' "inline-flex items-center gap-[3px] ml-1 rounded-full cursor-pointer"
      , attr "aria-expanded" (if isNoteOpen "seal" m then "true" else "false")
      , attr "aria-label" Text.official
      , HA.title Text.official
      , HA.onClick (links (ToggleNote "seal"))
      ]
      ([ sealSvg ] <> if isNoteOpen "seal" m then [ HE.span [ HA.class' "text-[11px] font-semibold text-info" ] [ HE.text Text.officialShort ] ] else [])
  else none

banner :: LinksModel -> LinksData -> Link -> Html Message
banner m _ link = case link.status of
  Stopped ->
    HE.div [ HA.class' ("mb-2 " <> noteBox errorTone), attr "data-testid" "link-stopped" ]
      [ icon s14 IBan
      , HE.span [ HA.class' "flex-1" ] [ HE.text Text.stoppedByOperator ]
      , noteTrigger m "stopped" Text.stoppedPostsHiddenLabel "" [ icon s14 IEyeOff ]
      , noteText m "stopped" "" Text.stoppedPostsHidden
      ]
  Unlinked ->
    HE.div [ HA.class' ("mb-2 border-dashed " <> noteBox (T.borderTheme <> " " <> T.textSecondary)), attr "data-testid" "link-unlinked" ]
      [ icon s14 IUnlink
      , HE.span [ HA.class' "flex-1 min-w-[8em]" ] [ HE.text (Text.unlinkedOn (maybe "" linkDate link.unlinkedAt)) ]
      , noteTrigger m "unlinked" Text.unlinkedPostsShownLabel "" [ icon s14 IGlobe ]
      , if link.relinkAvailable then extButton (connectTarget link) (Just IRefresh) Text.relink (Text.relinkTitle (nameOf link)) else none
      , noteText m "unlinked" "" Text.unlinkedPostsShown
      ]
  Active -> HE.div [ HA.class' "hidden" ] []

permRow :: Icon -> String -> Boolean -> String -> Array (Html Message) -> Html Message
permRow i name on desc extra =
  HE.div [ HA.class' ("flex gap-2 px-2 py-[7px] border bg-bg-primary " <> T.roundedTheme <> " " <> T.borderTheme) ]
    [ HE.span
        [ HA.class' ("w-[26px] h-[26px] rounded-lg flex items-center justify-center shrink-0 " <> if on then "bg-accent/14 text-accent" else "border border-dashed border-border " <> T.textMuted) ]
        [ icon s16 i ]
    , HE.div [ HA.class' "min-w-0 flex-1" ]
        ( [ HE.div [ HA.class' ("text-sm font-semibold " <> if on then T.textPrimary else T.textSecondary) ] [ HE.text name ]
          , HE.div [ HA.class' ("text-xs leading-snug " <> T.textSecondary) ] [ HE.text desc ]
          ]
            <> extra
        )
    , HE.span [ HA.class' ("self-start mt-1 inline-flex " <> if on then T.textSuccess else T.textMuted), attr "role" "img", attr "aria-label" (if on then Text.permOn else Text.permOff) ]
        [ icon s16 (if on then ICheck else IMinus) ]
    ]

-- | 非公開のトグル (即時に保存)。要求されていない・Member・送信中は無効で、理由はタップで開く
privateSwitch :: LinksModel -> LinksData -> Link -> Html Message
privateSwitch m d link =
  let
    reason =
      if not d.viewer.canManage then Just Text.ownerAdminOnly
      else if not link.privateRequested then Just Text.notRequested
      else Nothing
    sending = case m.pending of
      PendingPrivate id _ -> id == link.id
      _ -> false
    enabled = reason == Nothing && not (isPending m)
    checked = link.permissions.receivePrivate
  in
    HE.div [ HA.class' "mt-[5px] flex flex-wrap items-center gap-1" ]
      ( [ HE.label
            [ HA.class' ("inline-flex flex-wrap items-center gap-1 max-w-full pl-1 pr-1.5 py-[3px] border rounded-xl text-xs " <> T.borderTheme <> if reason == Nothing then " cursor-pointer" else " opacity-55 cursor-not-allowed")
            , attr "aria-label" Text.privateSwitchLabel
            ]
            [ HE.span [ HA.class' "relative inline-flex" ]
                [ HE.input
                    [ HA.type' "checkbox"
                    , HA.id ("link-private-" <> link.id)
                    , HA.class' "peer absolute inset-0 m-0 opacity-0 cursor-pointer disabled:cursor-not-allowed"
                    , HA.checked checked
                    , HA.disabled (not enabled)
                    , attr "aria-busy" (if sending then "true" else "false")
                    , HA.onCheck (\v -> links (SetPrivate link.id v))
                    ]
                , HE.span [ HA.class' "relative w-7 h-4 rounded-full bg-border transition-colors peer-checked:bg-accent after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-3 after:h-3 after:rounded-full after:bg-text-primary after:transition-[left] peer-checked:after:left-[14px] peer-checked:after:bg-bg-secondary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent/70" ] []
                ]
            , HE.span [ HA.class' "inline-flex gap-0.5" ] [ labelled "" Text.dm IMail, labelled "" Text.followersOnly ILockUsers ]
            , HE.span [ HA.class' "whitespace-nowrap" ] [ HE.text Text.privateSwitch ]
            , HE.span [ HA.class' ("whitespace-nowrap " <> T.textMuted) ] [ HE.text Text.optional ]
            ]
        ]
          <> case reason of
            Just text -> [ infoTrigger m "private-reason" Text.whyDisabled, noteText m "private-reason" "" text ]
            Nothing -> []
      )

-- | 📚 の行: 詳細を開いた link が active でコレクションを持っていないときだけ。現在の保持者 (無ければ「なし」) と、
-- | 管理できる人には「変更 ↗」(行き先は詳細を開いたサービス自身の connect_url、無ければトップ)
collectionTo :: LinksData -> Link -> Html Message
collectionTo d link =
  HE.div [ HA.class' "flex flex-wrap items-center gap-2 mt-[5px]", attr "data-testid" "link-collection-to" ]
    ( [ HE.span [ HA.class' ("inline-flex items-center gap-1 min-w-0 text-xs " <> T.textSecondary) ]
          ( [ icon s14 ILayers, HE.text Text.postList ]
              <> case d.collection of
                Just holder -> [ domainLink (maybe (hostOf holder.origin) nameOf (findLink holder.linkId d)) holder.origin ]
                Nothing -> [ HE.span [ HA.class' T.textMuted ] [ HE.text Text.postListNone ] ]
          )
      ]
        <> if d.viewer.canManage then [ extButton (connectTarget link) Nothing Text.change (Text.changeTitle (nameOf link)) ] else []
    )

-- | b5 解除の確認 (modal の dialog。Client/Dialog.js が focus と Escape を扱う)
confirmDialog :: LinksModel -> LinksData -> Link -> Html Message
confirmDialog m _ link =
  let
    name = nameOf link
    withPrivate = link.permissions.receivePrivate
    holds = link.permissions.collection
    sending = isPending m
  in
    HE.createElement "dialog"
      [ HA.class' "m-0 h-full max-h-none w-full max-w-none items-start justify-center border-0 bg-transparent px-2 pt-[85px] text-inherit open:flex max-sm:items-end max-sm:p-0 backdrop:bg-[#11111b]/60"
      , attr "data-username-dialog" "true"
      , attr "data-step" (if m.unlinkOutage then "unlink-outage" else "unlink")
      , attr "aria-labelledby" "unlink-title"
      , attr "data-testid" "unlink-dialog"
      ]
      [ HE.div [ HA.class' (T.surface <> " w-full max-w-[27rem] p-3.5 max-sm:max-w-none max-sm:rounded-b-none max-sm:pb-[30px]") ]
          [ HE.div [ HA.class' "flex items-center gap-1.5 mb-2.5" ]
              [ HE.button
                  [ HA.type' "button"
                  , HA.class' ("inline-flex items-center justify-center w-8 h-8 -my-1.5 -ml-2 -mr-0.5 rounded-lg cursor-pointer hover:text-text-primary " <> T.textMuted)
                  , attr "data-cancel" "true"
                  , attr "aria-label" Text.cancel
                  , HA.title Text.cancel
                  , HA.onClick (links GoBack)
                  ]
                  [ icon "w-[18px] h-[18px]" IX ]
              , HE.h2 [ HA.id "unlink-title", HA.class' ("text-base font-semibold " <> T.textHeading) ] [ HE.text Text.confirmTitle ]
              ]
          , if m.unlinkOutage then
              HE.div [ HA.class' ("mb-2 " <> noteBox errorTone), attr "role" "alert" ]
                [ icon s14 IAlert
                , HE.span [ HA.class' "flex-1 min-w-[8em]" ] [ HE.text Text.unlinkOutage ]
                , HE.button [ HA.type' "button", HA.class' ("cursor-pointer disabled:opacity-45 " <> smallButton), HA.disabled sending, attr "data-initial-focus" "true", HA.onClick (links ConfirmUnlink) ]
                    [ icon s14 IRefresh, HE.text Text.retry ]
                ]
            else HE.div [ HA.class' "hidden" ] []
          , HE.div [ HA.class' ("flex items-center gap-2 px-2 py-1.5 border bg-bg-primary " <> T.roundedTheme <> " " <> T.borderTheme) ]
              [ svcIcon true link
              , HE.div [ HA.class' "min-w-0 flex-1" ]
                  [ HE.div [ HA.class' ("inline-flex items-center gap-1 font-semibold " <> T.textHeading) ] [ HE.text name, sealStatic link ]
                  , HE.div_ [ domainLink name link.origin ]
                  ]
              ]
          , HE.div [ HA.class' "mt-2.5" ]
              ( [ HE.div [ HA.class' ("flex justify-end gap-2 px-0.5 text-[11px] " <> T.textMuted), attr "aria-hidden" "true" ]
                    [ HE.span [ HA.class' "w-[18px] text-center" ] [ HE.text Text.columnNow ], HE.span [ HA.class' "w-[18px]" ] [], HE.span [ HA.class' "w-[18px] text-center" ] [ HE.text Text.columnAfter ] ]
                , changing ISign Text.rowSign
                , keeping m ITrash Text.rowDelete (Just { key: "confirm-delete", text: Text.rowDeleteNote name })
                , changing IInbox (Text.rowReceive withPrivate)
                ]
                  <> (if holds then [ changing ILayers Text.rowCollection ] else [])
                  <>
                    [ keeping m IFile Text.rowPosts (Just { key: "confirm-posts", text: Text.rowPostsNote name })
                    , keeping m IUser Text.rowAddress Nothing
                    ]
              )
          , if holds then HE.div [ HA.class' ("mt-1.5 " <> noteBox alertTone) ] [ icon s14 ILayers, HE.span [ HA.class' "flex-1" ] [ HE.text Text.collectionWillEmpty ] ]
            else HE.div [ HA.class' "hidden" ] []
          , HE.div [ HA.class' "mt-3 flex justify-end" ]
              [ HE.button
                  [ HA.type' "button"
                  , HA.id "unlink-confirm"
                  , HA.class' ("inline-flex items-center justify-center gap-1.5 px-3 py-[7px] text-sm font-medium cursor-pointer bg-error text-bg-secondary hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed max-sm:flex-1 " <> T.roundedTheme)
                  , HA.disabled (m.unlinkOutage || sending)
                  , HA.onClick (links ConfirmUnlink)
                  ]
                  [ icon s14 IUnlink, HE.text Text.confirmUnlink ]
              ]
          ]
      ]

rowClass :: String
rowClass = "flex flex-wrap items-center gap-x-2 px-0.5 py-[5px] border-b border-dashed last:border-0 text-[13px] border-border"

-- | 解除で止まる項目 (今 ✓ → 後 ✕)
changing :: Icon -> String -> Html Message
changing i name =
  HE.div [ HA.class' rowClass ]
    [ HE.span [ HA.class' ("inline-flex " <> T.textSecondary) ] [ icon s14 i ]
    , HE.span [ HA.class' "flex-1 min-w-0" ] [ HE.text name ]
    , HE.span [ HA.class' "inline-flex w-[18px] justify-center" ] [ labelled T.textSuccess Text.columnNow ICheck ]
    , HE.span [ HA.class' ("inline-flex w-[18px] justify-center " <> T.textMuted) ] [ icon s14 IArrow ]
    , HE.span [ HA.class' "inline-flex w-[18px] justify-center" ] [ labelled T.textError Text.stopsAfter IX ]
    ]

-- | 解除しても変わらない項目 (✓ 1 つ)。補足があれば、名前の横の印をタップで開く
keeping :: LinksModel -> Icon -> String -> Maybe { key :: String, text :: String } -> Html Message
keeping m i name note =
  HE.div [ HA.class' rowClass ]
    ( [ HE.span [ HA.class' ("inline-flex " <> T.textSecondary) ] [ icon s14 i ]
      , HE.span [ HA.class' "flex-1 min-w-0 inline-flex items-center gap-1" ]
          ([ HE.text name ] <> maybe [] (\n -> [ infoTrigger m n.key (Text.aboutRow name) ]) note)
      , HE.span [ HA.class' "inline-flex w-[70px] justify-center" ] [ labelled T.textSuccess Text.unchanged ICheck ]
      ]
        <> maybe [] (\n -> [ noteText m n.key "pb-0.5" n.text ]) note
    )

-- ---------------------------------------------------------------------------
-- トースト (結果)
-- ---------------------------------------------------------------------------

toastView :: LinksModel -> Html Message
toastView m = case m.toast of
  Nothing -> HE.div [ HA.class' "hidden" ] []
  Just t ->
    HE.div
      [ attr "role" "status"
      , attr "data-testid" "links-toast"
      , HA.class' ("fixed left-1/2 bottom-[30px] -translate-x-1/2 z-40 max-w-[calc(100%-16px)] flex items-center gap-2 whitespace-nowrap rounded-full border bg-bg-surface shadow-[0_4px_14px_rgba(0,0,0,0.35)] py-1.5 pr-2 pl-3 text-[13px] " <> T.borderTheme <> " " <> T.textPrimary)
      ]
      case t.kind of
        ToastSaved value ->
          [ privatePair value Nothing
          , HE.span [ HA.class' "truncate" ] [ HE.text (Text.privateToast t.serviceName value) ]
          , toastButton IUndo Text.undo (SetPrivate t.linkId (not value))
          ]
        ToastSaveFailed value ->
          [ HE.span [ HA.class' "inline-flex text-error" ] [ icon s14 IAlert ]
          , HE.span [ HA.class' "truncate" ] [ HE.text (Text.saveFailed t.serviceName) ]
          , toastButton IRefresh Text.retry (SetPrivate t.linkId value)
          ]
        ToastUnlinked ->
          [ HE.span [ HA.class' "inline-flex text-success" ] [ icon s14 ICheck ]
          , HE.span [ HA.class' "truncate" ] [ HE.text (Text.unlinkedToast t.serviceName) ]
          ]
  where
  toastButton i label msg =
    HE.button [ HA.type' "button", HA.class' ("cursor-pointer disabled:opacity-45 " <> smallButton), HA.disabled (isPending m), HA.onClick (links msg) ]
      [ icon s14 i, HE.text label ]

-- | 何も出さない位置の置き場 (空のテキストは SSR の HTML に残らず、再開で要素の対応がずれるため要素で置く)
none :: Html Message
none = HE.span [ HA.class' "hidden" ] []
