module Test.LinksSpec where

import Prelude

import App.Api.ProfileLinks (errorFromCode)
import App.Api.GraphQL.Types (AccountResponse(..))
import App.Links.Types (Fetching(..), Link, LinkError(..), LinkStatus(..), LinksData, LinksMsg(..), Notice(..), OrgRole(..), Pending(..), Screen(..), ToastKind(..), emptyLinksModel)
import App.Message (Message(..))
import App.Model (Model, RemoteData(..))
import App.Route (Route(..))
import Client.Update (mkUpdate)
import Data.Array (find, length)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..), isJust)
import Data.Tuple (Tuple(..), fst, snd)
import Effect (Effect)
import Test.UpdateSpec (base)
import Test.Util (check)
import Unsafe.Coerce (unsafeCoerce)

-- | model と、その update が出した effect の数 (fetch・mutation・トーストの自動消去)。中身は Aff なので件数で確かめる
step :: Model -> LinksMsg -> Tuple Model Int
step model msg = let Tuple m fx = mkUpdate (unsafeCoerce unit) model (Links msg) in Tuple m (length fx)

next :: Model -> LinksMsg -> Model
next model msg = fst (step model msg)

effects :: Model -> LinksMsg -> Int
effects model msg = snd (step model msg)

link :: String -> String -> Link
link id name =
  { id
  , status: Active
  , unlinkReason: Nothing
  , serviceName: Just name
  , official: false
  , origin: "https://" <> id <> ".example"
  , connectUrl: Nothing
  , linkedAt: "2026-11-02T09:00:00Z"
  , unlinkedAt: Nothing
  , permissions: { sign: true, receive: true, receivePrivate: false, collection: false }
  , privateRequested: true
  , relinkAvailable: false
  }

holder :: Link
holder = (link "l1" "Booskiff") { permissions = { sign: true, receive: true, receivePrivate: true, collection: true } }

second :: Link
second = link "l2" "Gallery"

owner :: LinksData
owner = { viewer: { canManage: true, orgRole: Nothing, orgName: Nothing }, collection: Just { linkId: "l1", origin: holder.origin }, items: [ holder, second ] }

-- | Profile を開いていて、一覧を取得済み (世代 1)
loaded :: Model
loaded = base
  { route = Just (AccountDetail "acc_1")
  , links = emptyLinksModel { profileId = Just "prof_1", linksData = Just owner, fetchSeq = 1, opSeq = 0 }
  }

privateOf :: String -> Model -> Maybe Boolean
privateOf id m = do
  d <- m.links.linksData
  l <- find (\x -> x.id == id) d.items
  pure l.permissions.receivePrivate

toastKind :: Model -> Maybe ToastKind
toastKind m = map (_.kind) m.links.toast

run :: Effect Unit
run = do
  -- b1 を開く
  let entered = step (base { route = Just (AccountDetail "acc_1") }) (EnterLinks "prof_1")
  check "EnterLinks: 取得を 1 回始める" 1 (snd entered)
  check "EnterLinks: 取得中 (世代が進む)" (Tuple InFlight 2) (let l = (fst entered).links in Tuple l.fetching l.fetchSeq)
  check "EnterLinks: 同じ Profile を開き直しても取り直さない" 0 (effects (fst entered) (EnterLinks "prof_1"))
  check "EnterLinks: 別の Profile では状態を捨てて取得する (世代は戻らない)" (Tuple (Just "prof_2") true)
    (let l = (next loaded (EnterLinks "prof_2")).links in Tuple l.profileId (l.fetchSeq > 1 && l.linksData == Nothing))

  -- 取得の応答 (最新の世代だけを使う)
  let fetching = next loaded RefetchLinks
  check "RefetchLinks: focus / visible で取り直す" 1 (effects loaded RefetchLinks)
  check "RefetchLinks: 取得中は重ねて取らない" 0 (effects fetching RefetchLinks)
  check "RefetchLinks: Profile を開いていなければ何もしない" 0 (effects (base { links = emptyLinksModel }) RefetchLinks)
  check "LinksLoaded: 最新の世代の応答を反映する" (Just 1) (map (\d -> length d.items) (next fetching (LinksLoaded 2 (owner { items = [ holder ] }))).links.linksData)
  check "LinksLoaded: 古い世代の応答は捨てる" (Just 2) (map (\d -> length d.items) (next fetching (LinksLoaded 1 (owner { items = [ holder ] }))).links.linksData)
  check "LinksLoadFailed: 取得済みの値は消さず、失敗を記録する" (Tuple FetchFailed true)
    (let l = (next fetching (LinksLoadFailed 2 Retryable)).links in Tuple l.fetching (isJust l.linksData))
  check "LinksLoadFailed: 読めたあとの取り直しの失敗は帯にしない (前の一覧を残す)" false (next fetching (LinksLoadFailed 2 Retryable)).links.loadFailed

  -- 初回の取得の失敗 (J2): 帯、再試行、成功で消える
  let firstFailed = next (fst entered) (LinksLoadFailed 2 Retryable)
  check "LinksLoadFailed: 初回の取得の失敗は帯にする" (Tuple (Tuple FetchFailed true) false) (let l = firstFailed.links in Tuple (Tuple l.fetching l.loadFailed) (isJust l.linksData))
  check "初回の取得中は帯を出さない" false (fst entered).links.loadFailed
  check "LinksLoadFailed: 古い世代の失敗は捨てる (帯にしない)" false (next (fst entered) (LinksLoadFailed 1 Retryable)).links.loadFailed
  check "RefetchLinks (再試行): 失敗のあとに取り直す。取得中は帯を残す" (Tuple (Tuple InFlight true) 1) (let r = step firstFailed RefetchLinks in Tuple (Tuple (fst r).links.fetching (fst r).links.loadFailed) (snd r))
  check "RefetchLinks (再試行): 取得中は重ねて取らない" 0 (effects (next firstFailed RefetchLinks) RefetchLinks)
  check "LinksLoadFailed: 再試行の失敗でも帯は残り、ボタンは戻る" (Tuple FetchFailed true) (let l = (next (next firstFailed RefetchLinks) (LinksLoadFailed 3 Retryable)).links in Tuple l.fetching l.loadFailed)
  check "LinksLoaded: 再試行が成功すると帯が消えて一覧になる" (Tuple false (Just 1)) (let l = (next (next firstFailed RefetchLinks) (LinksLoaded 3 (owner { items = [ holder ] }))).links in Tuple l.loadFailed (map (\d -> length d.items) l.linksData))
  check "LinksLoaded: 別の Profile を開くと帯は消える" false (next firstFailed (EnterLinks "prof_2")).links.loadFailed

  -- 非公開の切替 → トースト → 元に戻す
  let toggled = step loaded (SetPrivate "l2" true)
  check "SetPrivate: 先に表示を切り替え、送信を 1 回始める (取り直しは出さない)" (Tuple (Just true) 1) (Tuple (privateOf "l2" (fst toggled)) (snd toggled))
  check "SetPrivate: 送信中の状態と、元の値" (PendingPrivate "l2" false) (fst toggled).links.pending
  check "SetPrivate: 送信中は取り直さない (focus・visible)" 0 (effects (fst toggled) RefetchLinks)
  check "SetPrivate: 送信中に始める前の取り直しの応答は捨てる" (Just true) (privateOf "l2" (next (fst toggled) (LinksLoaded 1 owner)))
  check "SetPrivate: 送信中は別の切替を受け付けない" 0 (effects (fst toggled) (SetPrivate "l1" false))
  check "SetPrivate: 送信中は解除の確認も開かない" true ((next (fst toggled) (OpenConfirm "l2")).links.screen == ScreenList)
  let savedRow = second { permissions = second.permissions { receivePrivate = true } }
  let saved = step (fst toggled) (PrivateSaved 1 "l2" savedRow)
  check "PrivateSaved: トースト「非公開 オン」と、トーストの自動消去と取り直し" (Tuple (Just (ToastSaved true)) 2) (Tuple (toastKind (fst saved)) (snd saved))
  check "PrivateSaved: 送信中が解ける" NoPending (fst saved).links.pending
  check "PrivateSaved: トーストはサービス名と link を持つ" (Just { linkId: "l2", serviceName: "Gallery" })
    (map (\t -> { linkId: t.linkId, serviceName: t.serviceName }) (fst saved).links.toast)
  check "PrivateSaved: 古い変更の応答は捨てる" (Just true) (privateOf "l2" (next (fst toggled) (PrivateSaved 0 "l2" second)))
  check "SetPrivate: 「元に戻す」は反対の値で同じ変更を送る" (Tuple (Just false) 1)
    (let undone = step (fst saved) (SetPrivate "l2" false) in Tuple (privateOf "l2" (fst undone)) (snd undone))
  check "SetPrivate: 次の操作を始めるとトーストは消える" Nothing (toastKind (next (fst saved) (SetPrivate "l2" false)))
  check "DismissToast: 別の ID のトーストは消さない" true (isJust (next (fst saved) (DismissToast 99)).links.toast)
  check "DismissToast: 自動消去" Nothing (toastKind (next (fst saved) (DismissToast 1)))

  -- 保存の失敗 → 元の値に戻る → 再試行
  let failed = step (fst toggled) (PrivateFailed 1 "l2" true Retryable)
  check "PrivateFailed(リトライできる): 元の値に戻し、「再試行」のトーストを出す" (Tuple (Just false) (Just (ToastSaveFailed true)))
    (Tuple (privateOf "l2" (fst failed)) (toastKind (fst failed)))
  check "PrivateFailed(リトライできる): 取り直す (トーストの自動消去はしない)" 1 (snd failed)
  check "PrivateFailed: 再試行は同じ値で同じ変更を送る" (Tuple (Just true) 1)
    (let retried = step (fst failed) (SetPrivate "l2" true) in Tuple (privateOf "l2" (fst retried)) (snd retried))
  check "PrivateFailed: 古い世代の失敗は捨てる" (Just true) (privateOf "l2" (next (fst toggled) (PrivateFailed 0 "l2" true Retryable)))
  check "PrivateFailed(既に解除済み): 一覧に戻り、帯を出す。トーストは出さない" (Tuple (Just NoticeAlreadyUnlinked) Nothing)
    (let m = next ((fst toggled) { links = (fst toggled).links { screen = ScreenDetail "l2" } }) (PrivateFailed 1 "l2" true AlreadyUnlinked) in Tuple m.links.notice (toastKind m))
  check "PrivateFailed(既に解除済み): 一覧へ戻り、取り直す (と、一覧の見出しへのフォーカス)" (Tuple ScreenList 2)
    (let r = step ((fst toggled) { links = (fst toggled).links { screen = ScreenDetail "l2" } }) (PrivateFailed 1 "l2" true AlreadyUnlinked) in Tuple (fst r).links.screen (snd r))
  for_ [ Forbidden, NotFound, PrivateNotRequested, Unexpected ] \err ->
    check ("PrivateFailed(" <> show err <> "): 元の値に戻し、取り直すだけ (新しい文言・帯・トーストは足さない)") (Tuple (Tuple (Just false) Nothing) (Tuple Nothing 1))
      (let r = step (fst toggled) (PrivateFailed 1 "l2" true err) in Tuple (Tuple (privateOf "l2" (fst r)) (toastKind (fst r))) (Tuple (fst r).links.notice (snd r)))

  -- 解除 (b5)
  let confirming = next (next loaded (OpenDetail "l2")) (OpenConfirm "l2")
  check "OpenConfirm: b5 を開く (取り直さない)" (Tuple (ScreenConfirm "l2") 0) (let r = step (next loaded (OpenDetail "l2")) (OpenConfirm "l2") in Tuple (fst r).links.screen (snd r))
  check "OpenConfirm: 一覧に無い link は開かない" ScreenList (next loaded (OpenConfirm "nope")).links.screen
  let unlinking = step confirming ConfirmUnlink
  check "ConfirmUnlink: 送信を 1 回始める。送信中は取り直さず、二重に送らない" (Tuple (PendingUnlink "l2") (Tuple 1 (Tuple 0 0)))
    (Tuple (fst unlinking).links.pending (Tuple (snd unlinking) (Tuple (effects (fst unlinking) RefetchLinks) (effects (fst unlinking) ConfirmUnlink))))
  check "ConfirmUnlink: 送信中は「戻る」でダイアログを閉じない" (ScreenConfirm "l2") (next (fst unlinking) GoBack).links.screen
  let done = step (fst unlinking) (UnlinkDone 1 "l2")
  check "UnlinkDone: 一覧に戻ってトースト。取り直す (トーストの自動消去と、見出しへのフォーカス)" (Tuple (Tuple ScreenList (Just ToastUnlinked)) 3) (Tuple (Tuple (fst done).links.screen (toastKind (fst done))) (snd done))
  check "UnlinkDone: 「解除済み N」を開く (解除した行が見える)" true (fst done).links.historyOpen
  check "UnlinkDone: 古い世代の応答は捨てる" (ScreenConfirm "l2") (next (fst unlinking) (UnlinkDone 0 "l2")).links.screen
  let outage = step (fst unlinking) (UnlinkFailed 1 "l2" Retryable)
  check "UnlinkFailed(障害): ダイアログに留まり、再試行だけを出す (取り直してもダイアログは閉じない)" (Tuple (Tuple (ScreenConfirm "l2") true) (Tuple NoPending 1))
    (Tuple (Tuple (fst outage).links.screen (fst outage).links.unlinkOutage) (Tuple (fst outage).links.pending (snd outage)))
  check "UnlinkFailed(障害): 取り直しの応答でも画面と障害の表示は変わらない" (Tuple (ScreenConfirm "l2") true)
    (let m = next (fst outage) (LinksLoaded 4 owner) in Tuple m.links.screen m.links.unlinkOutage)
  check "UnlinkFailed(障害): 再試行は同じ送信をもう一度行う" (Tuple (PendingUnlink "l2") (Tuple false 1))
    (let r = step (fst outage) ConfirmUnlink in Tuple (fst r).links.pending (Tuple (fst r).links.unlinkOutage (snd r)))
  check "UnlinkFailed(既に解除済み): 一覧に戻り、帯を出す" (Tuple ScreenList (Just NoticeAlreadyUnlinked))
    (let m = next (fst unlinking) (UnlinkFailed 1 "l2" AlreadyUnlinked) in Tuple m.links.screen m.links.notice)
  for_ [ Forbidden, NotFound, Unexpected ] \err ->
    check ("UnlinkFailed(" <> show err <> "): 一覧に戻って取り直すだけ (新しい文言は足さない。フォーカスは見出しへ)") (Tuple (Tuple ScreenList Nothing) (Tuple Nothing 2))
      (let r = step (fst unlinking) (UnlinkFailed 1 "l2" err) in Tuple (Tuple (fst r).links.screen (fst r).links.notice) (Tuple (toastKind (fst r)) (snd r)))

  -- 取り直しとダイアログ
  check "LinksLoaded: ダイアログの対象が残る限り、取り直しても閉じない (解除済みになっていても)" (ScreenConfirm "l2")
    (next confirming (LinksLoaded 2 (owner { items = [ holder, second { status = Unlinked } ] }))).links.screen
  check "LinksLoaded: 対象の link が一覧から無くなったら一覧に戻る" ScreenList (next confirming (LinksLoaded 2 (owner { items = [ holder ] }))).links.screen
  check "LinksLoaded: 詳細の対象が無くなっても同じ" ScreenList (next (next loaded (OpenDetail "l2")) (LinksLoaded 2 (owner { items = [ holder ] }))).links.screen

  -- 画面の切り替え (URL は変えない)
  let detail = step loaded (OpenDetail "l2")
  check "OpenDetail: b3 を開く (取り直す。フォーカスは「戻る」へ)" (Tuple (ScreenDetail "l2") 2) (Tuple (fst detail).links.screen (snd detail))
  check "OpenDetail: 一覧に無い link は開かない" ScreenList (next loaded (OpenDetail "nope")).links.screen
  check "GoBack: b5 → b3 (取り直さない)" (Tuple (ScreenDetail "l2") 0) (let r = step confirming GoBack in Tuple (fst r).links.screen (snd r))
  check "GoBack: b3 → b1 (取り直す。フォーカスは開いていた行へ)" (Tuple ScreenList 2) (let r = step (next loaded (OpenDetail "l2")) GoBack in Tuple (fst r).links.screen (snd r))
  check "GoBack: b1 では何もしない" (Tuple ScreenList 0) (let r = step loaded GoBack in Tuple (fst r).links.screen (snd r))
  check "画面の切り替えで URL (route) は変わらない" true ((next confirming GoBack).route == Just (AccountDetail "acc_1"))

  -- 補足 (タップで開閉)
  check "ToggleNote: 開閉する" (Tuple [ "note-a" ] []) (let opened = next loaded (ToggleNote "note-a") in Tuple opened.links.openNotes (next opened (ToggleNote "note-a")).links.openNotes)
  check "ToggleNote: 画面を切り替えると閉じる" [] (next (next loaded (ToggleNote "note-a")) (OpenDetail "l2")).links.openNotes
  check "ToggleNote: b5 を開くと閉じる" [] (next (next (next loaded (OpenDetail "l2")) (ToggleNote "note-a")) (OpenConfirm "l2")).links.openNotes

  -- 「解除済み N」の開閉 (画面を切り替えても保つ)
  check "ToggleHistory: 開閉する" (Tuple true false) (let opened = next loaded ToggleHistory in Tuple opened.links.historyOpen (next opened ToggleHistory).links.historyOpen)
  check "ToggleHistory: b3 を開いて戻っても開いたまま" true (next (next (next loaded ToggleHistory) (OpenDetail "l2")) GoBack).links.historyOpen
  check "UnlinkFailed(既に解除済み): 「解除済み N」を開く" true (next (fst unlinking) (UnlinkFailed 1 "l2" AlreadyUnlinked)).links.historyOpen

  -- 帯
  check "DismissNotice: 帯を閉じる" Nothing (next ((fst toggled) { links = (fst toggled).links { notice = Just NoticeAlreadyUnlinked } }) DismissNotice).links.notice

  -- 別の画面に移ると状態を捨て、古い応答が混ざらない
  let away = fst (mkUpdate (unsafeCoerce unit) (fst toggled) (UrlChanged (Just Home)))
  check "UrlChanged: 連携の状態を捨てる" (Tuple Nothing Nothing) (Tuple away.links.profileId (map (const unit) away.links.linksData))
  check "UrlChanged: 古い変更・取得の応答は捨てる" true
    ( let
        late = next (next (next away (PrivateSaved 1 "l2" savedRow)) (LinksLoaded 1 owner)) (PrivateFailed 1 "l2" true Retryable)
      in
        late.links.linksData == Nothing && late.links.toast == Nothing
    )

  -- 権限と可否の表示は、サーバーの値のまま持つ (クライアントで再計算しない)
  let org = { viewer: { canManage: false, orgRole: Just RoleMember, orgName: Just "ShuttlePub Team" }, collection: Nothing, items: [ second ] }
  check "LinksLoaded: viewer (canManage・orgRole・orgName) をそのまま保持する" (Just { canManage: false, orgRole: Just RoleMember, orgName: Just "ShuttlePub Team" })
    (map _.viewer (next fetching (LinksLoaded 2 org)).links.linksData)

  -- Account の詳細が読めたら b1 を開く (Profile が分かるときだけ)
  check "AccountDetailLoaded: Profile が分かれば連携を開く" 1 (effects' (accountWith (Just "prof_1")))
  check "AccountDetailLoaded: Profile が無ければ開かない" 0 (effects' (accountWith Nothing))

  -- BFF の extensions.code → 失敗の種別
  check "errorFromCode: 403 / 404 / 409 / 422" [ Forbidden, NotFound, AlreadyUnlinked, PrivateNotRequested ]
    (map (errorFromCode <<< Just) [ "FORBIDDEN", "NOT_FOUND", "LINK_ALREADY_UNLINKED", "PRIVATE_NOT_REQUESTED" ])
  check "errorFromCode: 503・UPSTREAM_ERROR はリトライできる失敗" [ Retryable, Retryable ]
    (map (errorFromCode <<< Just) [ "TEMPORARILY_UNAVAILABLE", "UPSTREAM_ERROR" ])
  check "errorFromCode: 契約違反・未知・code 無しは想定外 (リトライできる失敗にしない)" [ Unexpected, Unexpected, Unexpected ]
    [ errorFromCode (Just "INVALID_UPSTREAM_RESPONSE"), errorFromCode (Just "WHATEVER"), errorFromCode Nothing ]
  check "errorFromCode: 認証切れ" Unauthenticated (errorFromCode (Just "UNAUTHENTICATED"))
  where
  accountWith profileId =
    let
      acc = AccountResponse
        { createdAt: "2026-01-01T00:00:00Z"
        , displayName: Nothing
        , id: "acc_1"
        , isBot: false
        , moderation: Nothing
        , name: "acc_1"
        , profileId
        , profileUsername: Nothing
        , publicKey: Nothing
        }
    in
      AccountDetailLoaded "acc_1" { account: acc, profile: Nothing, metadata: [] }
  effects' msg = length (snd (mkUpdate (unsafeCoerce unit) (base { route = Just (AccountDetail "acc_1"), selectedAccount = Loading }) msg))
