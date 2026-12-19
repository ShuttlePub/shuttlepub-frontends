-- | Profile の連携の管理 (フロー B、モック B v3) の画面の文言。文言はここだけに置く (host には置かない)。
module App.Links.Text where

import Prelude

-- | 非公開が要求されていない連携のトグルの理由 (L-B3)。この 1 か所だけで定義する
notRequested :: String
notRequested = "要求なし"

-- | 組織の Member に出す、閲覧のみの理由
ownerAdminOnly :: String
ownerAdminOnly = "Owner/Admin のみ変更できます"

readOnlyLabel :: String
readOnlyLabel = "閲覧のみ (" <> ownerAdminOnly <> ")"

sectionTitle :: String
sectionTitle = "連携"

startFromServices :: String
startFromServices = "連携は各サービスから始めます"

noLinks :: String
noLinks = "連携しているサービスはありません"

noActiveLinks :: String
noActiveLinks = "連携中のサービスはありません"

collectionEmpty :: String
collectionEmpty = "投稿一覧は空です"

alreadyUnlinked :: String
alreadyUnlinked = "この連携は解除済みです"

unlinkedCount :: Int -> String
unlinkedCount n = "解除済み " <> show n

unlinkedOnLabel :: String
unlinkedOnLabel = "解除した日"

linkedOnLabel :: String
linkedOnLabel = "連携した日"

stoppedChip :: String
stoppedChip = "停止"

stoppedByOperator :: String
stoppedByOperator = "運営により切断されました"

stoppedPostsHidden :: String
stoppedPostsHidden = "過去の投稿も表示されなくなります"

stoppedPostsHiddenLabel :: String
stoppedPostsHiddenLabel = "過去の投稿は非表示"

unlinkedOn :: String -> String
unlinkedOn date = date <> " に解除"

unlinkedPostsShown :: String
unlinkedPostsShown = "過去の投稿は表示され続けます"

unlinkedPostsShownLabel :: String
unlinkedPostsShownLabel = "過去の投稿は公開中"

profileSuspended :: String
profileSuspended = "この Profile は停止中です"

profileSuspendedNote :: String
profileSuspendedNote = "連携先からの投稿・反応は止まっています"

profileSuspendedLabel :: String
profileSuspendedLabel = "連携は止まっています"

roleAdmin :: String
roleAdmin = "管理者"

roleMember :: String
roleMember = "メンバー"

orgLabel :: String
orgLabel = "組織"

roleLabel :: String
roleLabel = "この組織でのあなたの役割"

official :: String
official = "公式サービス"

officialShort :: String
officialShort = "公式"

openService :: String -> String
openService name = name <> " を開く (別タブ)"

opensInNewTab :: String
opensInNewTab = "(別タブで開く)"

relink :: String
relink = "再連携"

relinkTitle :: String -> String
relinkTitle name = name <> " で連携し直す (別タブ)"

details :: String -> String
details name = name <> " の詳細"

back :: String
back = "戻る"

permSign :: String
permSign = "署名"

permReceive :: String
permReceive = "受け取り"

permCollection :: String
permCollection = "コレクション"

permPrivate :: Boolean -> String
permPrivate on = "非公開 (DM・フォロワー限定): " <> if on then "オン" else "オフ"

permOn :: String
permOn = "有効"

permOff :: String
permOff = "なし"

signDesc :: String -> String
signDesc name = name <> " がこの Profile として投稿・反応・削除できます"

receiveDesc :: String -> String
receiveDesc name = "この Profile 宛ての投稿や反応を " <> name <> " に届けます"

collectionDesc :: String -> String
collectionDesc name = "投稿一覧の参照先を " <> name <> " にします"

privateSwitch :: String
privateSwitch = "非公開も受け取る"

privateSwitchLabel :: String
privateSwitchLabel = "非公開も受け取る: DM とフォロワー限定の投稿 (任意)"

optional :: String
optional = "任意"

dm :: String
dm = "DM"

followersOnly :: String
followersOnly = "フォロワー限定"

whyDisabled :: String
whyDisabled = "変更できない理由"

postList :: String
postList = "投稿一覧: "

postListNone :: String
postListNone = "なし"

change :: String
change = "変更"

changeTitle :: String -> String
changeTitle name = name <> " で連携し直して投稿一覧の参照先にする (別タブ)"

unlinkButton :: String
unlinkButton = "連携を解除"

-- 解除の確認 (b5)
confirmTitle :: String
confirmTitle = "連携を解除"

cancel :: String
cancel = "キャンセル"

columnNow :: String
columnNow = "今"

columnAfter :: String
columnAfter = "後"

stopsAfter :: String
stopsAfter = "解除後は止まる"

unchanged :: String
unchanged = "変わらない"

rowSign :: String
rowSign = "署名 (投稿・反応)"

rowDelete :: String
rowDelete = "削除・取り消し"

rowDeleteNote :: String -> String
rowDeleteNote name = name <> " は過去の投稿を削除・取り消しできます"

rowReceive :: Boolean -> String
rowReceive withPrivate = "受け取り" <> if withPrivate then " (非公開を含む)" else ""

rowCollection :: String
rowCollection = "コレクション"

rowPosts :: String
rowPosts = "過去の投稿"

rowPostsNote :: String -> String
rowPostsNote name = "URL はそのまま。" <> name <> " が応答する限り表示されます"

rowAddress :: String
rowAddress = "アドレス・フォロワー"

aboutRow :: String -> String
aboutRow name = name <> " について"

collectionWillEmpty :: String
collectionWillEmpty = "投稿一覧が空になります"

confirmUnlink :: String
confirmUnlink = "解除する"

unlinkOutage :: String
unlinkOutage = "一時的な障害で解除できませんでした"

retry :: String
retry = "再試行"

-- 連携の一覧の初回の取得に失敗した (見出しの下の帯)
loadFailed :: String
loadFailed = "読み込めませんでした"

-- トースト
privateToast :: String -> Boolean -> String
privateToast name on = name <> ": 非公開 " <> if on then "オン" else "オフ"

undo :: String
undo = "元に戻す"

saveFailed :: String -> String
saveFailed name = name <> ": 保存できませんでした"

unlinkedToast :: String -> String
unlinkedToast name = name <> " との連携を解除しました"
