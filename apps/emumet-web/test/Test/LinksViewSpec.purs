-- | 連携の管理 (フロー B) の画面の描き分け。描画した HTML で、サーバーの値だけで表示が決まること、
-- | 補足のタップ表示の aria、外部リンクの属性、結果ごとの表示を確かめる。
module Test.LinksViewSpec where

import Prelude

import App.Fixtures (aliceDetail, linksCut, linksMulti, suspendedAlice, withLinks, withoutLinks)
import App.Links.Text as Text
import App.Links.Types (Fetching(..), LinksData, LinksModel, Notice(..), OrgRole(..), Pending(..), Screen(..), ToastKind(..), emptyLinksModel)
import App.Model (Model)
import App.View (view)
import Data.Array (all, drop, filter, length, uncons)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains, split)
import Data.String.CodeUnits (indexOf, take)
import Data.String.CodeUnits as SCU
import Data.Tuple (Tuple(..))
import Effect (Effect)
import Flame.Renderer.String as FRS
import Test.Util (check)

render :: LinksData -> LinksModel -> Effect String
render d links = FRS.render (view (withLinks d links aliceDetail))

renderModel :: Model -> Effect String
renderModel m = FRS.render (view m)

has :: String -> String -> Boolean
has needle html = contains (Pattern needle) html

count :: String -> String -> Int
count needle html = length (split (Pattern needle) html) - 1

orgNameText :: String
orgNameText = "ShuttlePub Team"

-- | 組織アイコンの aria-label (既存の文言「組織」)
orgIconLabel :: String
orgIconLabel = "aria-label=\"" <> Text.orgLabel <> "\""

-- | b1 の組織の行 (links-org-role) から後ろ
orgLinePart :: String -> String
orgLinePart html = case split (Pattern "data-testid=\"links-org-role\"") html of
  [ _, rest ] -> rest
  _ -> ""

-- | needles が、この順に (それぞれ前の出現より後ろに) 現れる
orderedBefore :: Array String -> String -> Boolean
orderedBefore needles html = case uncons needles of
  Nothing -> true
  Just { head, tail } -> case indexOf (Pattern head) html of
    Nothing -> false
    Just i -> orderedBefore tail (SCU.drop (i + SCU.length head) html)

-- | id を持つ要素が hidden か (aria-controls の参照先は閉じていても残る)
hiddenById :: String -> String -> Maybe Boolean
hiddenById id html = case drop 1 (split (Pattern ("id=\"" <> id <> "\"")) html) of
  [ rest ] -> Just (has "hidden=\"hidden\"" (take (fromMaybe 0 (indexOf (Pattern ">") rest)) rest))
  _ -> Nothing

-- | id を持つ要素の開始タグ (属性の並びによらない)。無ければ空
startTagById :: String -> String -> String
startTagById id html = case split (Pattern ("id=\"" <> id <> "\"")) html of
  [ before, after ] -> SCU.drop (fromMaybe 0 (SCU.lastIndexOf (Pattern "<") before)) before <> take (fromMaybe 0 (indexOf (Pattern ">") after)) after
  _ -> ""

-- | id を持つ要素があり、disabled 属性を持つか (class の disabled:… とは区別する)。要素が無ければ Nothing
disabledById :: String -> String -> Maybe Boolean
disabledById id html = case startTagById id html of
  "" -> Nothing
  tag -> Just (has "disabled=\"disabled\"" tag)

-- | 初回の取得の失敗の帯から後ろ (帯の中の要素を調べる)
fromBand :: String -> String
fromBand html = case split (Pattern "data-testid=\"links-load-failed\"") html of
  [ _, rest ] -> rest
  _ -> ""

-- | 「連携」の見出しが帯より前にある (帯は見出しの下)
headingBeforeBand :: String -> Boolean
headingBeforeBand html = fromMaybe false ((<) <$> indexOf (Pattern "id=\"links-heading\"") html <*> indexOf (Pattern "data-testid=\"links-load-failed\"") html)

-- | b5 の dialog の中だけ (背後の b3 を除く)
dialogPart :: String -> String
dialogPart html = case drop 1 (split (Pattern "data-testid=\"unlink-dialog\"") html) of
  [ inner ] -> inner
  _ -> ""

member :: LinksData -> LinksData
member d = d { viewer = { canManage: false, orgRole: Just RoleMember, orgName: Just "ShuttlePub Team" } }

-- | <a> の開始タグ (属性の並びによらない)
anchorTags :: String -> Array String
anchorTags html = map (\chunk -> take (fromMaybe 0 (indexOf (Pattern ">") chunk)) chunk) (drop 1 (split (Pattern "<a ") html))

-- | target="_blank" のリンクが 1 つ以上あり、すべて rel="noopener noreferrer" を持つか
externalLinksSafe :: String -> Boolean
externalLinksSafe html =
  let
    blank = filter (has "target=\"_blank\"") (anchorTags html)
  in
    length blank > 0 && all (has "rel=\"noopener noreferrer\"") blank

run :: Effect Unit
run = do
  -- b1 一覧
  multi <- render linksMulti emptyLinksModel
  check "b1: 連携の節と、行ごとの詳細ボタン" (Tuple3 true true true) (Tuple3 (has "data-testid=\"links-section\"" multi) (has "id=\"link-open-booskiff\"" multi) (has "id=\"link-open-gallery\"" multi))
  check "b1: 「連携は各サービスから始めます」の 1 行" 1 (count Text.startFromServices multi)
  check "b1: 外部リンクはすべて別タブ・noopener noreferrer" true (externalLinksSafe multi)
  check "b1: 既存の欄は畳んだ「Profile／メタデータ／設定」(既定は閉じる)" (Tuple3 3 true false)
    (Tuple3 (count "<details" multi) (has ">Profile</h2>" multi && has ">メタデータ</h2>" multi && has ">設定</h2>" multi) (has "<details open" multi))
  check "b1: 個人の Profile では役割を出さない" false (has "data-testid=\"links-org-role\"" multi)
  check "b1: 個人の Profile では組織名も組織アイコンも出さない" false (has orgNameText multi || has orgIconLabel multi)
  check "b1: 停止中でなければ帯を出さない" false (has "data-testid=\"links-suspended\"" multi)
  check "b1: 保持者がいれば「投稿一覧は空です」を出さない" false (has Text.collectionEmpty multi)
  noHolder <- render (linksMulti { collection = Nothing }) emptyLinksModel
  check "b1: 連携中があり保持者がいなければ「投稿一覧は空です」" true (has Text.collectionEmpty noHolder)
  none <- render (linksMulti { items = [], collection = Nothing }) emptyLinksModel
  check "b1(none): 空の表示と「連携は各サービスから始めます」" (Tuple3 true 1 false) (Tuple3 (has Text.noLinks none) (count Text.startFromServices none) (has "link-open-" none))

  -- 解除済み (折りたたみ) と再連携 (relink_available だけで出す)
  cutClosed <- render linksCut emptyLinksModel
  check "b1(cut): 「解除済み 2」は閉じていて aria-expanded=false・aria-controls" true
    (has (Text.unlinkedCount 2) cutClosed && has "aria-expanded=\"false\" aria-controls=\"links-history\"" cutClosed)
  check "b1(cut): 停止の行は赤い「停止」で残る" true (has Text.stoppedChip cutClosed && has "id=\"link-open-spamhub\"" cutClosed)
  cutOpen <- render linksCut (emptyLinksModel { historyOpen = true })
  check "b1(cut を開く): 再連携は relink_available の行 (Reader) にだけ出る" 1 (count (Text.relinkTitle "Reader") cutOpen)
  check "b1(cut を開く): 同じサービスの連携中がある解除済み (Gallery) には出ない" false (has (Text.relinkTitle "Gallery") cutOpen)
  check "b1(cut を開く): 同じサービスの連携中と解除済みが 2 行並ぶ" (Tuple true true) (Tuple (has "id=\"link-open-gallery\"" cutOpen) (has "id=\"link-open-gallery-old\"" cutOpen))
  check "b1(cut を開く): 再連携の行き先は connect_url (無ければ origin)" true (has "href=\"https://reader.example\"" cutOpen)
  let relinkOff = linksCut { items = map (\l -> l { relinkAvailable = false }) linksCut.items }
  noRelink <- render relinkOff (emptyLinksModel { historyOpen = true })
  check "再連携: サーバーが false なら出さない (クライアントで再計算しない)" false (has Text.relink noRelink)

  -- 停止中 (帯と補足のタップ表示)
  susp <- renderModel (withLinks linksMulti emptyLinksModel suspendedAlice)
  check "susp: 帯「この Profile は停止中です」" true (has Text.profileSuspended susp)
  check "susp: 補足は閉じていて (aria-expanded=false)、aria-controls の先は hidden" (Tuple true (Just true))
    (Tuple (has "aria-expanded=\"false\" aria-controls=\"links-note-suspended\"" susp) (hiddenById "links-note-suspended" susp))
  check "susp: 行は薄く (opacity-50)" true (has "opacity-50" susp)
  suspOpen <- renderModel (withLinks linksMulti (emptyLinksModel { openNotes = [ "suspended" ] }) suspendedAlice)
  check "susp: 開くと aria-expanded=true で補足の文が見える" true
    (has "aria-expanded=\"true\" aria-controls=\"links-note-suspended\"" suspOpen && has Text.profileSuspendedNote suspOpen)
  check "susp: 開いた補足は hidden ではない" (Just false) (hiddenById "links-note-suspended" suspOpen)
  check "cut: 解除済みは閉じていると hidden、開くと見える" (Tuple (Just true) (Just false)) (Tuple (hiddenById "links-history" cutClosed) (hiddenById "links-history" cutOpen))

  -- 組織
  admin <- render (linksMulti { viewer = { canManage: true, orgRole: Just RoleAdmin, orgName: Just "ShuttlePub Team" } }) emptyLinksModel
  check "orgAdmin: 「管理者」と、閲覧のみの印なし" (Tuple true false) (Tuple (has Text.roleAdmin admin) (has Text.readOnlyLabel admin))
  owner <- render (linksMulti { viewer = { canManage: true, orgRole: Just RoleOwner, orgName: Just "ShuttlePub Team" } }) emptyLinksModel
  check "orgOwner: owner は admin と同じ「管理者」" true (has Text.roleAdmin owner)
  check "orgAdmin b1: 組織アイコンの次に組織名、その次に役割 (モック B v3 の orgLine の並び)" true
    ( orderedBefore [ orgIconLabel, orgNameText, Text.roleAdmin ] (orgLinePart admin)
    )
  check "orgAdmin b1: 組織名は一覧の組織行にだけ出る (連携の行・詳細の欄には出ない)" 1 (count orgNameText admin)
  detailOrgAdmin <- render (linksMulti { viewer = { canManage: true, orgRole: Just RoleAdmin, orgName: Just "ShuttlePub Team" } }) (emptyLinksModel { screen = ScreenDetail "booskiff" })
  check "orgAdmin b3: 連携日の欄に「組織アイコン＋組織名」が続く (連携日 → 組織名の順)" true
    (orderedBefore [ "data-testid=\"link-detail\"", Text.linkedOnLabel, "data-testid=\"link-detail-org-name\"", orgNameText ] detailOrgAdmin)
  check "orgAdmin b3: 組織アイコンの aria は既存の「組織」" true (has ("data-testid=\"link-detail-org-name\"") detailOrgAdmin && has orgIconLabel detailOrgAdmin)
  detailPersonal <- render linksMulti (emptyLinksModel { screen = ScreenDetail "booskiff" })
  check "b3: 個人の Profile では組織名の欄も組織アイコンも出ない" false (has "data-testid=\"link-detail-org-name\"" detailPersonal || has orgIconLabel detailPersonal || has orgNameText detailPersonal)
  -- 組織の Profile でも名前が無い異常値では、従来どおりアイコン＋役割だけ (BFF が契約違反として弾くので通常は起きない)
  noName <- render (linksMulti { viewer = { canManage: true, orgRole: Just RoleAdmin, orgName: Nothing } }) emptyLinksModel
  check "orgAdmin: 名前が無ければ従来どおりアイコン＋役割だけ" (Tuple true false) (Tuple (has Text.roleAdmin noName) (has orgNameText noName))
  -- Member にはサーバーが relink_available=false を返す (再連携の可否はサーバーが計算する)
  mem <- render (member relinkOff) (emptyLinksModel { historyOpen = true })
  check "orgMember: 「メンバー」と閲覧のみの印 (タップで理由)" true (has Text.roleMember mem && has Text.readOnlyLabel mem && has "aria-controls=\"links-note-readonly\"" mem)
  check "orgMember: 再連携は出さない (サーバーの relink_available が false)" false (has Text.relink mem)

  -- b3 連携先の詳細
  holderDetail <- render linksMulti (emptyLinksModel { screen = ScreenDetail "booskiff" })
  check "b3(保持者自身): 📚 の行は出ない" false (has "data-testid=\"link-collection-to\"" holderDetail)
  check "b3: URL を変えず、Profile の節は出さず詳細だけ" (Tuple true false) (Tuple (has "data-testid=\"link-detail\"" holderDetail) (has "data-testid=\"links-section\"" holderDetail))
  check "b3: 「連携を解除」と「戻る」" (Tuple true true) (Tuple (has "id=\"link-unlink\"" holderDetail) (has "id=\"links-back\"" holderDetail))
  check "b3: 公式の印はタップで「公式」を開く (aria-expanded)" true (has "aria-expanded=\"false\" aria-label=\"公式サービス\"" holderDetail)
  other <- render linksMulti (emptyLinksModel { screen = ScreenDetail "notes" })
  check "b3(保持していない行): 📚 に現在の保持者のドメインと「変更」" (Tuple3 true true true)
    (Tuple3 (has "data-testid=\"link-collection-to\"" other) (has ">booskiff.example</span>" other) (has (Text.changeTitle "Notebook") other))
  check "b3: 「変更」の行き先は詳細を開いたサービス自身 (connect_url が無ければトップ)" true (has "href=\"https://notes.example\"" other)
  check "b3: 外部リンクはすべて別タブ・noopener noreferrer" true (externalLinksSafe other)
  noHolderDetail <- render (linksMulti { collection = Nothing }) (emptyLinksModel { screen = ScreenDetail "notes" })
  check "b3(保持者なし): 「投稿一覧: なし」と「変更」" (Tuple true true) (Tuple (has (">" <> Text.postListNone <> "<") noHolderDetail) (has (Text.changeTitle "Notebook") noHolderDetail))
  memberDetail <- render (member linksMulti) (emptyLinksModel { screen = ScreenDetail "notes" })
  check "b3(Member): 📚 の参照先は出るが「変更」と「連携を解除」は出ない" (Tuple3 true false false)
    (Tuple3 (has ">booskiff.example</span>" memberDetail) (has (Text.changeTitle "Notebook") memberDetail) (has "id=\"link-unlink\"" memberDetail))
  check "b3(Member): トグルは無効で、理由はタップで開く" (Tuple (Just true) true) (Tuple (disabledById "link-private-notes" memberDetail) (has "aria-controls=\"links-note-private-reason\"" memberDetail))
  notReq <- render linksMulti (emptyLinksModel { screen = ScreenDetail "gallery", openNotes = [ "private-reason" ] })
  check "b3(要求なし): トグルは無効で、開いた補足に「要求なし」" true
    (has "aria-expanded=\"true\" aria-controls=\"links-note-private-reason\"" notReq && has (">" <> Text.notRequested <> "<") notReq)
  requested <- render linksMulti (emptyLinksModel { screen = ScreenDetail "notes" })
  check "b3(要求あり・管理者): 理由の印は出さず、トグルは有効" (Tuple false (Just false)) (Tuple (has "links-note-private-reason" requested) (disabledById "link-private-notes" requested))
  check "b3(要求なし): トグルは無効" (Just true) (disabledById "link-private-gallery" notReq)
  sending <- render linksMulti (emptyLinksModel { screen = ScreenDetail "notes", pending = PendingPrivate "notes" true })
  check "b3(送信中): 解除のボタンも無効" true (has "id=\"link-unlink\"" sending && has "aria-busy=\"true\"" sending)
  stopped <- render linksCut (emptyLinksModel { screen = ScreenDetail "spamhub" })
  check "b3(停止): 帯「運営により切断されました」と、タップで開く補足。操作なし" (Tuple3 true true false)
    (Tuple3 (has Text.stoppedByOperator stopped) (has "aria-controls=\"links-note-stopped\"" stopped) (has "id=\"link-unlink\"" stopped))
  unlinked <- render linksCut (emptyLinksModel { screen = ScreenDetail "reader" })
  check "b3(解除済み): 「<日付> に解除」と補足、再連携、トグル・解除なし" true
    (has (Text.unlinkedOn "2026-10-18") unlinked && has "aria-controls=\"links-note-unlinked\"" unlinked && has (Text.relinkTitle "Reader") unlinked && not (has "link-private-reader" unlinked) && not (has "id=\"link-unlink\"" unlinked))

  -- b5 解除の確認
  confirm <- render linksMulti (emptyLinksModel { screen = ScreenConfirm "notes" })
  check "b5: modal の dialog (Dialog.js)・× は data-cancel" true (has "data-username-dialog=\"true\"" confirm && has "data-cancel=\"true\"" confirm)
  check "b5: 列見出し「今」「後」と、非公開がオンなら「受け取り (非公開を含む)」" true (has (">" <> Text.columnNow <> "<") confirm && has (">" <> Text.columnAfter <> "<") confirm && has (Text.rowReceive true) confirm)
  check "b5(保持していない): コレクションの行と「投稿一覧が空になります」は出さない" (Tuple false false) (Tuple (has (">" <> Text.rowCollection <> "<") (dialogPart confirm)) (has Text.collectionWillEmpty confirm))
  check "b5: 補足 2 つ (削除・取り消し、過去の投稿) はタップで開く" true (has "aria-controls=\"links-note-confirm-delete\"" confirm && has "aria-controls=\"links-note-confirm-posts\"" confirm)
  confirmOpen <- render linksMulti (emptyLinksModel { screen = ScreenConfirm "notes", openNotes = [ "confirm-posts" ] })
  check "b5: 開いた補足の文" true (has (Text.rowPostsNote "Notebook") confirmOpen && has "aria-expanded=\"true\" aria-controls=\"links-note-confirm-posts\"" confirmOpen)
  check "b5: 開いた補足だけが見え、他は hidden" (Tuple (Just false) (Just true)) (Tuple (hiddenById "links-note-confirm-posts" confirmOpen) (hiddenById "links-note-confirm-delete" confirmOpen))
  galleryConfirm <- render linksMulti (emptyLinksModel { screen = ScreenConfirm "gallery" })
  check "b5: 非公開がオフなら「受け取り」だけ" false (has (Text.rowReceive true) galleryConfirm)
  holds <- render linksMulti (emptyLinksModel { screen = ScreenConfirm "booskiff" })
  check "b5(保持している): コレクションの行と「投稿一覧が空になります」" (Tuple true true) (Tuple (has (">" <> Text.rowCollection <> "<") (dialogPart holds)) (has Text.collectionWillEmpty holds))
  outage <- render linksMulti (emptyLinksModel { screen = ScreenConfirm "booskiff", unlinkOutage = true })
  check "b5(障害): 「一時的な障害で解除できませんでした」と「再試行」、「解除する」は無効" (Tuple true (Just true))
    (Tuple (has Text.unlinkOutage outage && has (">" <> Text.retry <> "<") outage && has "role=\"alert\"" outage) (disabledById "unlink-confirm" outage))
  check "b5(通常): 「解除する」は有効" (Just false) (disabledById "unlink-confirm" holds)

  -- 結果
  saved <- render linksMulti (emptyLinksModel { screen = ScreenDetail "notes", toast = Just { id: 1, kind: ToastSaved false, linkId: "notes", serviceName: "Notebook" } })
  check "saved: トースト「<サービス>: 非公開 オフ」と「元に戻す」" true (has (Text.privateToast "Notebook" false) saved && has (">" <> Text.undo <> "<") saved)
  failed <- render linksMulti (emptyLinksModel { screen = ScreenDetail "notes", toast = Just { id: 2, kind: ToastSaveFailed true, linkId: "notes", serviceName: "Notebook" } })
  check "保存の失敗: 同じトーストの位置に「保存できませんでした」と「再試行」" true (has (Text.saveFailed "Notebook") failed && has (">" <> Text.retry <> "<") failed)
  unlinkedToast <- render linksCut (emptyLinksModel { historyOpen = true, toast = Just { id: 3, kind: ToastUnlinked, linkId: "notes", serviceName: "Notebook" } })
  check "解除: 一覧にトースト" true (has (Text.unlinkedToast "Notebook") unlinkedToast && has "data-testid=\"links-section\"" unlinkedToast)
  gone <- render linksCut (emptyLinksModel { notice = Just NoticeAlreadyUnlinked })
  check "gone: 一覧に帯「この連携は解除済みです」" true (has Text.alreadyUnlinked gone && has "data-testid=\"links-notice\"" gone)

  -- 一覧の初回の取得の失敗 (J2): 見出しの下の帯、再試行中は帯を残してボタンを無効にして回転、読めたあとの失敗では出さない
  loadFailed <- renderModel (withoutLinks FetchFailed aliceDetail)
  check "初回の失敗: 「連携」見出しの下に帯「読み込めませんでした」と「再試行」 (role=alert は 1 つ)" (Tuple3 true true 1)
    (Tuple3 (has Text.loadFailed loadFailed && headingBeforeBand loadFailed) (has (">" <> Text.retry <> "<") (fromBand loadFailed)) (count "role=\"alert\"" loadFailed))
  check "初回の失敗: 一覧は出さない。「再試行」は有効で回転していない" (Tuple3 0 (Just false) false)
    (Tuple3 (count "data-link-row" loadFailed) (disabledById "links-retry" loadFailed) (has "animate-spin" (fromBand loadFailed)))
  check "初回の失敗: 「連携しているサービスはありません」は出さない (連携が無いと誤解させない)" false (has Text.noLinks loadFailed)
  retrying <- renderModel (withoutLinks InFlight aliceDetail)
  check "再試行中: 帯を残し、ボタンを無効にして回転表示する (role=alert は同じ 1 つ)" (Tuple3 true (Just true) true)
    (Tuple3 (has Text.loadFailed retrying && count "role=\"alert\"" retrying == 1) (disabledById "links-retry" retrying) (has "animate-spin" (fromBand retrying)))
  let loadingFirst = withoutLinks InFlight aliceDetail
  firstLoad <- renderModel (loadingFirst { links = loadingFirst.links { loadFailed = false } })
  check "初回の取得中 (まだ失敗していない): 帯を出さない" (Tuple false false) (Tuple (has Text.loadFailed firstLoad) (has "links-load-failed" firstLoad))
  afterFail <- render linksMulti (emptyLinksModel { fetching = FetchFailed })
  check "読めたあとの取り直しの失敗: 帯を出さず、前の一覧を残す" (Tuple3 false false true) (Tuple3 (has Text.loadFailed afterFail) (has "links-load-failed" afterFail) (has "id=\"link-open-booskiff\"" afterFail))

  -- 文言の置き場所
  check "「要求なし」の定数" "要求なし" Text.notRequested

data Tuple3 a b c = Tuple3 a b c

derive instance (Eq a, Eq b, Eq c) => Eq (Tuple3 a b c)

instance (Show a, Show b, Show c) => Show (Tuple3 a b c) where
  show (Tuple3 a b c) = "(Tuple3 " <> show a <> " " <> show b <> " " <> show c <> ")"
