-- | 新規登録の BOT の確認 (Emumet の登録 hook が検証する)。取れなければ Nothing。
module Client.Turnstile (token) where

import Prelude

import Data.Either (hush)
import Data.Maybe (Maybe)
import Effect.Aff (Aff, attempt)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)

foreign import _token :: String -> EffectFnAff String

token :: String -> Aff (Maybe String)
token siteKey = hush <$> attempt (fromEffectFnAff (_token siteKey))
