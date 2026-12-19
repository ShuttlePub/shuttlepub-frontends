-- | Profile の連携の管理 (フロー B) の状態・メッセージ・語彙。表示の可否はサーバーの値 (viewer・status・relinkAvailable・
-- | privateRequested・permissions) だけで決め、クライアントでは再計算しない。
module App.Links.Types where

import Prelude

import Data.Argonaut.Decode (class DecodeJson)
import Data.Argonaut.Decode.Generic (genericDecodeJson)
import Data.Argonaut.Encode (class EncodeJson)
import Data.Argonaut.Encode.Generic (genericEncodeJson)
import Data.Array (any, find)
import Data.Generic.Rep (class Generic)
import Data.Maybe (Maybe(..), isJust)

data LinkStatus = Active | Stopped | Unlinked

derive instance Generic LinkStatus _
derive instance Eq LinkStatus

instance Show LinkStatus where
  show = case _ of
    Active -> "Active"
    Stopped -> "Stopped"
    Unlinked -> "Unlinked"

instance EncodeJson LinkStatus where
  encodeJson = genericEncodeJson

instance DecodeJson LinkStatus where
  decodeJson = genericDecodeJson

data UnlinkReason = ByOwner | ByOperator | ByAccountDeactivated

derive instance Generic UnlinkReason _
derive instance Eq UnlinkReason

instance EncodeJson UnlinkReason where
  encodeJson = genericEncodeJson

instance DecodeJson UnlinkReason where
  decodeJson = genericDecodeJson

-- | 組織の Profile での見る人の role。個人の Profile では Nothing
data OrgRole = RoleOwner | RoleAdmin | RoleMember

derive instance Generic OrgRole _
derive instance Eq OrgRole

instance Show OrgRole where
  show = case _ of
    RoleOwner -> "RoleOwner"
    RoleAdmin -> "RoleAdmin"
    RoleMember -> "RoleMember"

instance EncodeJson OrgRole where
  encodeJson = genericEncodeJson

instance DecodeJson OrgRole where
  decodeJson = genericDecodeJson

type Permissions =
  { sign :: Boolean
  , receive :: Boolean
  , receivePrivate :: Boolean
  , collection :: Boolean
  }

type Link =
  { id :: String
  , status :: LinkStatus
  , unlinkReason :: Maybe UnlinkReason
  , serviceName :: Maybe String
  , official :: Boolean
  , origin :: String
  , connectUrl :: Maybe String
  , linkedAt :: String
  , unlinkedAt :: Maybe String
  , permissions :: Permissions
  , privateRequested :: Boolean
  , relinkAvailable :: Boolean
  }

type Viewer =
  { canManage :: Boolean
  , orgRole :: Maybe OrgRole
  , orgName :: Maybe String
  }

-- | 現在のコレクション保持者 (active な link)。保持者がいなければ Nothing
type Collection =
  { linkId :: String
  , origin :: String
  }

type LinksData =
  { viewer :: Viewer
  , collection :: Maybe Collection
  , items :: Array Link
  }

-- | 失敗の種別 (BFF の extensions.code)。Retryable は TEMPORARILY_UNAVAILABLE・UPSTREAM_ERROR・ネットワーク断
data LinkError
  = Unauthenticated
  | Forbidden
  | NotFound
  | AlreadyUnlinked
  | PrivateNotRequested
  | Retryable
  | Unexpected

derive instance Eq LinkError

instance Show LinkError where
  show = case _ of
    Unauthenticated -> "Unauthenticated"
    Forbidden -> "Forbidden"
    NotFound -> "NotFound"
    AlreadyUnlinked -> "AlreadyUnlinked"
    PrivateNotRequested -> "PrivateNotRequested"
    Retryable -> "Retryable"
    Unexpected -> "Unexpected"

-- | 表示している画面。URL は変えず、ページ内の状態で切り替える (b1 一覧 → b3 連携先の詳細 → b5 解除の確認)
data Screen = ScreenList | ScreenDetail String | ScreenConfirm String

derive instance Generic Screen _
derive instance Eq Screen

instance Show Screen where
  show = case _ of
    ScreenList -> "ScreenList"
    ScreenDetail id -> "ScreenDetail " <> id
    ScreenConfirm id -> "ScreenConfirm " <> id

instance EncodeJson Screen where
  encodeJson = genericEncodeJson

instance DecodeJson Screen where
  decodeJson = genericDecodeJson

-- | 一覧の取得の状態 (取得済みの値は消さない)
data Fetching = Idle | InFlight | FetchFailed

derive instance Generic Fetching _
derive instance Eq Fetching

instance Show Fetching where
  show = case _ of
    Idle -> "Idle"
    InFlight -> "InFlight"
    FetchFailed -> "FetchFailed"

instance EncodeJson Fetching where
  encodeJson = genericEncodeJson

instance DecodeJson Fetching where
  decodeJson = genericDecodeJson

-- | トーストの種類。文言は View が作る (サービス名と値を持つ)
data ToastKind
  -- 保存できた (値は設定した値。「元に戻す」はその反対で同じ mutation を送る)
  = ToastSaved Boolean
  -- 保存できなかった (値は設定しようとした値。「再試行」はその値で同じ mutation を送る。表示は元の値に戻してある)
  | ToastSaveFailed Boolean
  | ToastUnlinked

derive instance Generic ToastKind _
derive instance Eq ToastKind

instance Show ToastKind where
  show = case _ of
    ToastSaved v -> "ToastSaved " <> show v
    ToastSaveFailed v -> "ToastSaveFailed " <> show v
    ToastUnlinked -> "ToastUnlinked"

instance EncodeJson ToastKind where
  encodeJson = genericEncodeJson

instance DecodeJson ToastKind where
  decodeJson = genericDecodeJson

type Toast =
  { id :: Int
  , kind :: ToastKind
  , linkId :: String
  , serviceName :: String
  }

-- | 一覧の上に出す帯 (「この連携は解除済みです」)
data Notice = NoticeAlreadyUnlinked

derive instance Generic Notice _
derive instance Eq Notice

instance Show Notice where
  show NoticeAlreadyUnlinked = "NoticeAlreadyUnlinked"

instance EncodeJson Notice where
  encodeJson = genericEncodeJson

instance DecodeJson Notice where
  decodeJson = genericDecodeJson

-- | 送信中の変更 (1 つだけ。送信中はそのトグルとボタンを無効にし、取り直さない)
data Pending
  = NoPending
  -- 非公開の切替 (link の ID と、切り替える前の値。リトライできない失敗で戻す)
  | PendingPrivate String Boolean
  | PendingUnlink String

derive instance Generic Pending _
derive instance Eq Pending

instance Show Pending where
  show = case _ of
    NoPending -> "NoPending"
    PendingPrivate id previous -> "PendingPrivate " <> id <> " " <> show previous
    PendingUnlink id -> "PendingUnlink " <> id

instance EncodeJson Pending where
  encodeJson = genericEncodeJson

instance DecodeJson Pending where
  decodeJson = genericDecodeJson

type LinksModel =
  { -- この状態がどの Profile のものか (Account の詳細を開いたときに決まる)
    profileId :: Maybe String
  , linksData :: Maybe LinksData
  , fetching :: Fetching
  -- 初回の取得が失敗して、まだ一覧を読めていない (連携の見出しの下に「読み込めませんでした」の帯を出す。一覧を読めたら消える)
  , loadFailed :: Boolean
  , screen :: Screen
  , pending :: Pending
  -- 解除が障害で失敗した (ダイアログに留まり、「再試行」だけを出す。「解除する」は無効)
  , unlinkOutage :: Boolean
  , toast :: Maybe Toast
  , toastSeq :: Int
  , notice :: Maybe Notice
  -- 開いている補足 (タップで開く短い表示)。画面を切り替えると閉じる
  , openNotes :: Array String
  -- 一覧の「解除済み N」を開いているか (画面を切り替えても保つ。解除したあとは開く)
  , historyOpen :: Boolean
  -- 取り直しの世代。送信を始めると進め、古い取り直しの応答は捨てる
  , fetchSeq :: Int
  -- 変更の世代。古い変更の応答は捨てる
  , opSeq :: Int
  }

emptyLinksModel :: LinksModel
emptyLinksModel =
  { profileId: Nothing
  , linksData: Nothing
  , fetching: Idle
  , loadFailed: false
  , screen: ScreenList
  , pending: NoPending
  , unlinkOutage: false
  , toast: Nothing
  , toastSeq: 0
  , notice: Nothing
  , openNotes: []
  , historyOpen: false
  , fetchSeq: 0
  , opSeq: 0
  }

data LinksMsg
  -- Account の詳細を開いた (b1 を開いた): この Profile の状態に切り替えて取得する
  = EnterLinks String
  -- window の focus / visibilitychange (visible)
  | RefetchLinks
  | LinksLoaded Int LinksData
  | LinksLoadFailed Int LinkError
  | OpenDetail String
  | OpenConfirm String
  -- 「戻る」: 一つ前の画面 (b5 → b3 → b1)
  | GoBack
  | ToggleNote String
  -- 一覧の「解除済み N」の開閉
  | ToggleHistory
  -- 非公開の切替・「元に戻す」・「再試行」はどれも「この link をこの値にする」
  | SetPrivate String Boolean
  | PrivateSaved Int String Link
  | PrivateFailed Int String Boolean LinkError
  -- 「解除する」と「再試行」
  | ConfirmUnlink
  | UnlinkDone Int String
  | UnlinkFailed Int String LinkError
  | DismissToast Int
  | DismissNotice

-- | 画面を切り替えたあとにフォーカスを移す先 (View の id と同じ)
headingId :: String
headingId = "links-heading"

backButtonId :: String
backButtonId = "links-back"

rowButtonId :: String -> String
rowButtonId linkId = "link-open-" <> linkId

findLink :: String -> LinksData -> Maybe Link
findLink linkId d = find (\l -> l.id == linkId) d.items

-- | 画面に対応する link (b3・b5)。b1 は Nothing
screenLink :: LinksModel -> Maybe Link
screenLink m = do
  d <- m.linksData
  case m.screen of
    ScreenList -> Nothing
    ScreenDetail id -> findLink id d
    ScreenConfirm id -> findLink id d

-- | 変更の送信中か
isPending :: LinksModel -> Boolean
isPending m = m.pending /= NoPending

-- | 補足が開いているか
isNoteOpen :: String -> LinksModel -> Boolean
isNoteOpen id m = any (_ == id) m.openNotes

hasData :: LinksModel -> Boolean
hasData m = isJust m.linksData
