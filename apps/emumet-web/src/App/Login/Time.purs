module App.Login.Time (parseIsoMs, hourMinute) where

-- | RFC 3339 の時刻を ms にする (読めなければ 0)
foreign import parseIsoMs :: String -> Number

-- | ローカル時刻の「HH:MM」
foreign import hourMinute :: Number -> String
