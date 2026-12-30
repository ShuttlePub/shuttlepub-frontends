module App.ReturnTo
  ( afterLoginUrl
  , consentReturnTo
  , currentPathname
  , currentReturnTo
  , currentViaCreate
  , loginUrl
  , oauthStartUrl
  , resumeUrl
  ) where

import Prelude

import Data.Maybe (Maybe(..), maybe)
import Data.String.Regex (Regex, test)
import Data.String.Regex.Flags (noFlags)
import Data.String.Regex.Unsafe (unsafeRegex)
import Effect (Effect)

-- | 同じタブで戻ってよい先は、同意の URL (`consent_challenge` だけを持つ) に限る。
-- | challenge の文字種は `A-Za-z0-9_-=`。長さは固定しない (Hydra の実測は 1,400 文字前後で上限は未検証)。
consentPattern :: Regex
consentPattern = unsafeRegex "^/oauth2/consent\\?consent_challenge=[A-Za-z0-9_=-]+$" noFlags

-- | 検査に通った値だけを返す。通らない値 (別の URL・別 origin・外部 URL・文字種の違反) は Nothing
consentReturnTo :: String -> Maybe String
consentReturnTo value = if test consentPattern value then Just value else Nothing

foreign import _currentReturnTo :: (String -> Maybe String) -> Maybe String -> Effect (Maybe String)

foreign import _currentVia :: Effect String

-- | 今のページの path (ログイン画面へ送る前の、どの画面から来たかの判定に使う)
foreign import currentPathname :: Effect String

foreign import encodeComponent :: String -> String

-- | 今のページの `?return_to=` (検査済み)。無ければ・検査に通らなければ Nothing
currentReturnTo :: Effect (Maybe String)
currentReturnTo = do
  raw <- _currentReturnTo Just Nothing
  pure (raw >>= consentReturnTo)

-- | ログイン画面の `?then=create` (Profile 作成画面から来た印。値は `create` だけを認める)
currentViaCreate :: Effect Boolean
currentViaCreate = do
  via <- _currentVia
  pure (via == "create")

-- | 未ログインで同意の URL を持つとき、ログイン画面へ return_to を引き継ぐ。
-- | Profile 作成画面 (`/accounts/new`) から来たときは `then=create` も付け、ログイン後に作成画面へ戻れるようにする
loginUrl :: Maybe String -> Boolean -> String
loginUrl Nothing _ = "/login"
loginUrl (Just r) viaCreate = "/login?return_to=" <> encodeComponent r <> (if viaCreate then "&then=create" else "")

-- | ログイン後に開くアプリ内の URL。検査済みの return_to が無ければ `/`、あれば同意の URL。
-- | 作成画面から来たときは、その return_to を付けた作成画面 (作成が済んでから同意へ戻る)
afterLoginUrl :: Maybe String -> Boolean -> String
afterLoginUrl Nothing _ = "/"
afterLoginUrl (Just r) false = r
afterLoginUrl (Just r) true = "/accounts/new?return_to=" <> encodeComponent r

-- | 2 段階認証で拒まれた認可を、BFF が覚えている戻り先でやり直す URL
resumeUrl :: String
resumeUrl = "/auth/oauth/resume"

-- | ログイン後の戻り先 (OAuth の開始 URL)。return_to が無ければ従来の `/`
oauthStartUrl :: Maybe String -> Boolean -> String
oauthStartUrl Nothing _ = "/auth/oauth/start?return_to=/"
oauthStartUrl returnTo viaCreate = "/auth/oauth/start?return_to=" <> encodeComponent (afterLoginUrl returnTo viaCreate)
