module Client.Refocus where

import Prelude

import Effect (Effect)

foreign import onRefocusImpl :: Effect Unit -> Effect Unit

-- | window の focus と visibilitychange (visible) のたびに action を呼ぶ。Client だけで呼ぶ
onRefocus :: Effect Unit -> Effect Unit
onRefocus = onRefocusImpl
