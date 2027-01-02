-- | passkey の作成と利用。取消・失敗は Nothing (どちらも画面に帯を出さない)。
module Client.WebAuthn (getPasskey, createPasskey, deviceName) where

import Prelude

import Data.Either (hush)
import Data.Maybe (Maybe)
import Effect (Effect)
import Effect.Aff (Aff, attempt)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)

foreign import _getPasskey :: String -> EffectFnAff String

foreign import _createPasskey :: String -> EffectFnAff String

foreign import deviceName :: Effect String

getPasskey :: String -> Aff (Maybe String)
getPasskey options = hush <$> attempt (fromEffectFnAff (_getPasskey options))

createPasskey :: String -> Aff (Maybe String)
createPasskey options = hush <$> attempt (fromEffectFnAff (_createPasskey options))
