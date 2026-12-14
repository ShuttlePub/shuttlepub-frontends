module App.ReturnTo
  ( consentReturnTo
  , currentReturnTo
  , loginUrl
  , oauthStartUrl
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

foreign import encodeComponent :: String -> String

-- | 今のページの `?return_to=` (検査済み)。無ければ・検査に通らなければ Nothing
currentReturnTo :: Effect (Maybe String)
currentReturnTo = do
  raw <- _currentReturnTo Just Nothing
  pure (raw >>= consentReturnTo)

-- | 未ログインで同意の URL を持つとき、ログイン画面へ return_to を引き継ぐ
loginUrl :: Maybe String -> String
loginUrl = maybe "/login" (\r -> "/login?return_to=" <> encodeComponent r)

-- | ログイン後の戻り先。検査済みの return_to があればそれ、無ければ従来の `/`
oauthStartUrl :: Maybe String -> String
oauthStartUrl returnTo = "/auth/oauth/start?return_to=" <> maybe "/" encodeComponent returnTo
