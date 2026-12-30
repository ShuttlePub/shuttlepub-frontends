module Client.Clock (readClock, currentError) where

import Data.Maybe (Maybe(..))
import Effect (Effect)

-- | 今の時刻 (ms) と画面のホスト
foreign import readClock :: Effect { now :: Number, host :: String }

foreign import currentErrorImpl :: (String -> Maybe String) -> Maybe String -> Effect (Maybe String)

-- | 今のページの `?error=`
currentError :: Effect (Maybe String)
currentError = currentErrorImpl Just Nothing
