-- | Profile の連携の管理 (フロー B) の update。権限・可否・再連携の判断はサーバーの値が正で、ここは画面の状態と
-- | 送信・取り直しの順序だけを持つ。
-- |
-- | 取り直し: b1 と b3 を開いたとき、結果を受け取ったとき、window の focus / visibilitychange (visible) のとき。
-- | 送信中は取り直さない (送信を始めると世代を進め、それ以前の取り直しの応答は捨てる)。取り直してもダイアログは閉じない。
module Client.Links
  ( updateLinks
  , resetLinks
  , savedToastMillis
  , unlinkedToastMillis
  ) where

import Prelude

import App.Admin.Time (focusById)
import App.Api.ProfileLinks as Api
import App.Links.Types (Fetching(..), Link, LinkError(..), LinksData, LinksModel, LinksMsg(..), Notice(..), Pending(..), Screen(..), Toast, ToastKind(..), backButtonId, emptyLinksModel, findLink, headingId, isPending, rowButtonId)
import App.Message (Message(..))
import App.Model (Model)
import Data.Array (delete, elem, (:))
import Data.Either (Either(..))
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing)
import Data.Time.Duration (Milliseconds(..))
import Data.Tuple (Tuple(..))
import Effect.Aff (Aff, delay)
import Effect.Class (liftEffect)

type Effects = Array (Aff (Maybe Message))

-- | 保存できたトースト (「元に戻す」付き) を出しておく時間
savedToastMillis :: Number
savedToastMillis = 6000.0

-- | 解除できたトーストを出しておく時間
unlinkedToastMillis :: Number
unlinkedToastMillis = 4000.0

-- | 別の Profile・別の画面へ移った (または session が切れた) とき。世代は進めて、古い応答が新しい状態に混ざらないようにする
resetLinks :: LinksModel -> LinksModel
resetLinks m = emptyLinksModel { fetchSeq = m.fetchSeq + 1, opSeq = m.opSeq + 1, toastSeq = m.toastSeq }

noFx :: Model -> Tuple Model Effects
noFx model = Tuple model []

setLinks :: Model -> LinksModel -> Model
setLinks model links = model { links = links }

-- | 認証切れは再ログイン (既存の SessionExpired)、それ以外はこの機能のメッセージ
deliver :: forall a. Aff (Either LinkError a) -> (a -> LinksMsg) -> (LinkError -> LinksMsg) -> Aff (Maybe Message)
deliver call ok ng = do
  result <- call
  pure $ Just $ case result of
    Left Unauthenticated -> SessionExpired
    Left err -> Links (ng err)
    Right value -> Links (ok value)

fetchAff :: Int -> String -> Aff (Maybe Message)
fetchAff seq profileId = deliver (Api.fetchLinks profileId) (LinksLoaded seq) (LinksLoadFailed seq)

setPrivateAff :: Int -> String -> String -> Boolean -> Aff (Maybe Message)
setPrivateAff seq profileId linkId target =
  deliver (Api.setPrivate profileId linkId target) (PrivateSaved seq linkId) (PrivateFailed seq linkId target)

unlinkAff :: Int -> String -> String -> Aff (Maybe Message)
unlinkAff seq profileId linkId =
  deliver (Api.unlinkLink profileId linkId) (const (UnlinkDone seq linkId)) (UnlinkFailed seq linkId)

-- | 一覧を取り直す。送信中は取り直さない (結果を受け取ったあとに取り直す)
startFetch :: Model -> Tuple Model Effects
startFetch model = case model.links.profileId of
  Just profileId | not (isPending model.links) ->
    let
      seq = model.links.fetchSeq + 1
    in
      Tuple (setLinks model (model.links { fetchSeq = seq, fetching = InFlight })) [ fetchAff seq profileId ]
  _ -> noFx model

-- | 取り直した結果に合わせて画面を直す。対象の link が一覧に無ければ一覧へ戻す (開いているダイアログは、対象が残る限り閉じない)
normalizeScreen :: LinksData -> Screen -> Screen
normalizeScreen d = case _ of
  ScreenDetail id | isNothing (findLink id d) -> ScreenList
  ScreenConfirm id | isNothing (findLink id d) -> ScreenList
  screen -> screen

-- | サービス名 (同意時の snapshot が無い旧い連携は origin)
nameOf :: Link -> String
nameOf link = fromMaybe link.origin link.serviceName

mapLink :: String -> (Link -> Link) -> LinksData -> LinksData
mapLink linkId f d = d { items = map (\l -> if l.id == linkId then f l else l) d.items }

setReceivePrivate :: Boolean -> Link -> Link
setReceivePrivate value link = link { permissions = link.permissions { receivePrivate = value } }

showToast :: ToastKind -> Link -> Model -> Tuple Model Effects
showToast kind link model =
  let
    links = model.links
    id = links.toastSeq + 1
    toast = { id, kind, linkId: link.id, serviceName: nameOf link } :: Toast
    dismissAfter = case kind of
      ToastSaved _ -> Just savedToastMillis
      ToastUnlinked -> Just unlinkedToastMillis
      -- 「再試行」を出しておく。操作するか、次の操作を始めるまで消さない
      ToastSaveFailed _ -> Nothing
  in
    Tuple (setLinks model (links { toast = Just toast, toastSeq = id }))
      ( case dismissAfter of
          Just ms -> [ delay (Milliseconds ms) $> Just (Links (DismissToast id)) ]
          Nothing -> []
      )

-- | 画面を切り替えたあと (描画の後) にフォーカスを移す。中身が入れ替わってもキーボードの位置を失わないようにする
focusAfter :: String -> Tuple Model Effects -> Tuple Model Effects
focusAfter id (Tuple model fx) =
  Tuple model (fx <> [ delay (Milliseconds 0.0) *> liftEffect (focusById id) $> Nothing ])

andThen :: Tuple Model Effects -> (Model -> Tuple Model Effects) -> Tuple Model Effects
andThen (Tuple model fx) next =
  let
    Tuple model' fx' = next model
  in
    Tuple model' (fx <> fx')

updateLinks :: Model -> LinksMsg -> Tuple Model Effects
updateLinks model msg = case msg of
  -- b1 を開いた。同じ Profile を開き直したときは何もしない (別の Profile なら状態を捨てて取得する)
  EnterLinks profileId ->
    if model.links.profileId == Just profileId then noFx model
    else startFetch (setLinks model ((resetLinks model.links) { profileId = Just profileId }))

  -- window の focus / visibilitychange (visible) と、初回の失敗の帯の「再試行」。取得中・送信中・Profile を開いていないときは何もしない
  RefetchLinks ->
    if isJust model.links.profileId && model.links.fetching /= InFlight then startFetch model
    else noFx model

  LinksLoaded seq d ->
    if seq /= model.links.fetchSeq then noFx model
    else noFx $ setLinks model (model.links { linksData = Just d, fetching = Idle, loadFailed = false, screen = normalizeScreen d model.links.screen })

  LinksLoadFailed seq _ ->
    if seq /= model.links.fetchSeq then noFx model
    -- 一覧を読めていないときの失敗だけ帯にする (読めたあとの取り直しの失敗は前の一覧を残す)
    else noFx $ setLinks model (model.links { fetching = FetchFailed, loadFailed = isNothing model.links.linksData })

  -- b3 を開く (取り直す)
  OpenDetail linkId -> case model.links.linksData of
    Just d | isJust (findLink linkId d) ->
      focusAfter backButtonId $ startFetch (setLinks model (model.links { screen = ScreenDetail linkId, openNotes = [], unlinkOutage = false, notice = Nothing }))
    _ -> noFx model

  -- b5 を開く。解除できる状態かどうかはサーバーの値 (viewer・status) で View が決め、ここでは対象と送信中だけを確かめる
  OpenConfirm linkId -> case model.links.linksData of
    Just d | isJust (findLink linkId d) && not (isPending model.links) ->
      noFx $ setLinks model (model.links { screen = ScreenConfirm linkId, openNotes = [], unlinkOutage = false })
    _ -> noFx model

  GoBack -> case model.links.screen of
    ScreenConfirm linkId | not (isPending model.links) ->
      noFx $ setLinks model (model.links { screen = ScreenDetail linkId, openNotes = [], unlinkOutage = false })
    ScreenDetail linkId ->
      focusAfter (rowButtonId linkId) $ startFetch (setLinks model (model.links { screen = ScreenList, openNotes = [] }))
    _ -> noFx model

  ToggleNote id ->
    let
      open = if elem id model.links.openNotes then delete id model.links.openNotes else id : model.links.openNotes
    in
      noFx $ setLinks model (model.links { openNotes = open })

  ToggleHistory -> noFx $ setLinks model (model.links { historyOpen = not model.links.historyOpen })

  -- 非公開の切替・「元に戻す」・「再試行」。表示を先に切り替え、失敗したら元の値に戻す
  SetPrivate linkId target -> case model.links.profileId, model.links.linksData of
    Just profileId, Just d | not (isPending model.links) -> case findLink linkId d of
      Just link ->
        let
          seq = model.links.opSeq + 1
        in
          Tuple
            ( setLinks model
                ( model.links
                    { linksData = Just (mapLink linkId (setReceivePrivate target) d)
                    , pending = PendingPrivate linkId link.permissions.receivePrivate
                    , opSeq = seq
                    , fetchSeq = model.links.fetchSeq + 1
                    , fetching = Idle
                    , toast = Nothing
                    , notice = Nothing
                    }
                )
            )
            [ setPrivateAff seq profileId linkId target ]
      Nothing -> noFx model
    _, _ -> noFx model

  PrivateSaved seq linkId row -> case model.links.pending of
    PendingPrivate id _ | seq == model.links.opSeq && id == linkId ->
      let
        cleared = setLinks model (model.links { pending = NoPending, linksData = map (mapLink linkId (const row)) model.links.linksData })
      in
        showToast (ToastSaved row.permissions.receivePrivate) row cleared `andThen` startFetch
    _ -> noFx model

  PrivateFailed seq linkId target err -> case model.links.pending of
    PendingPrivate id previous | seq == model.links.opSeq && id == linkId ->
      let
        reverted = model.links
          { pending = NoPending
          , linksData = map (mapLink linkId (setReceivePrivate previous)) model.links.linksData
          }
        link = model.links.linksData >>= findLink linkId
      in
        case err of
          -- 保存できなかった: 元の値に戻し、同じトーストの位置に「再試行」を出す
          Retryable -> case link of
            Just l -> showToast (ToastSaveFailed target) l (setLinks model reverted) `andThen` startFetch
            Nothing -> startFetch (setLinks model reverted)
          -- 別の場所で先に解除されていた: 一覧に戻って取り直し、帯を出す
          AlreadyUnlinked ->
            focusAfter headingId $ startFetch (setLinks model (reverted { screen = ScreenList, openNotes = [], historyOpen = true, notice = Just NoticeAlreadyUnlinked }))
          -- 権限を失った・対象が無い・要求が変わった・想定外: 新しい文言は足さず、取り直すだけ
          _ -> startFetch (setLinks model reverted)
    _ -> noFx model

  -- 「解除する」と、解除の障害のあとの「再試行」
  ConfirmUnlink -> case model.links.screen, model.links.profileId of
    ScreenConfirm linkId, Just profileId | not (isPending model.links) && isJust (model.links.linksData >>= findLink linkId) ->
      let
        seq = model.links.opSeq + 1
      in
        Tuple
          ( setLinks model
              ( model.links
                  { pending = PendingUnlink linkId
                  , unlinkOutage = false
                  , opSeq = seq
                  , fetchSeq = model.links.fetchSeq + 1
                  , fetching = Idle
                  , toast = Nothing
                  , notice = Nothing
                  }
              )
          )
          [ unlinkAff seq profileId linkId ]
    _, _ -> noFx model

  UnlinkDone seq linkId -> case model.links.pending of
    PendingUnlink id | seq == model.links.opSeq && id == linkId ->
      let
        link = model.links.linksData >>= findLink linkId
        back = setLinks model (model.links { pending = NoPending, screen = ScreenList, openNotes = [], historyOpen = true, unlinkOutage = false })
      in
        focusAfter headingId $ case link of
          Just l -> showToast ToastUnlinked l back `andThen` startFetch
          Nothing -> startFetch back
    _ -> noFx model

  UnlinkFailed seq linkId err -> case model.links.pending of
    PendingUnlink id | seq == model.links.opSeq && id == linkId ->
      let
        settled = model.links { pending = NoPending }
      in
        case err of
          -- 障害: ダイアログに留まり、「再試行」だけを出す (「解除する」は無効)
          Retryable -> startFetch (setLinks model (settled { unlinkOutage = true }))
          AlreadyUnlinked ->
            focusAfter headingId $ startFetch (setLinks model (settled { screen = ScreenList, openNotes = [], historyOpen = true, unlinkOutage = false, notice = Just NoticeAlreadyUnlinked }))
          -- 権限を失った・対象が無い・想定外: 新しい文言は足さず、一覧に戻って取り直すだけ
          _ -> focusAfter headingId $ startFetch (setLinks model (settled { screen = ScreenList, openNotes = [], unlinkOutage = false }))
    _ -> noFx model

  DismissToast id -> case model.links.toast of
    Just toast | toast.id == id -> noFx $ setLinks model (model.links { toast = Nothing })
    _ -> noFx model

  DismissNotice -> noFx $ setLinks model (model.links { notice = Nothing })
