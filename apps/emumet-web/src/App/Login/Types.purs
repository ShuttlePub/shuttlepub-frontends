-- | メールのコードのログイン (C-50 メール・C-51 コード・C-53 認証アプリ・C-54 リカバリーコード) の状態と応答。
-- | 画面は /login の中で切り替える (URL は変えない)。判定は BFF の応答だけを使い、ここでは行わない。
module App.Login.Types where

import Prelude

import Data.Argonaut.Decode (class DecodeJson)
import Data.Argonaut.Decode.Generic (genericDecodeJson)
import Data.Argonaut.Encode (class EncodeJson)
import Data.Argonaut.Encode.Generic (genericEncodeJson)
import Data.Generic.Rep (class Generic)
import Data.Int (ceil, floor, toNumber)
import Data.Maybe (Maybe(..), maybe)
import Data.String (Pattern(..), indexOf)
import Data.String.CodeUnits as CodeUnits

data SecondMethod = Totp | RecoveryCode

derive instance Eq SecondMethod
derive instance Generic SecondMethod _
instance EncodeJson SecondMethod where
  encodeJson = genericEncodeJson

instance DecodeJson SecondMethod where
  decodeJson = genericDecodeJson

data Screen = EmailScreen | CodeScreen | SecondScreen SecondMethod

derive instance Eq Screen
derive instance Generic Screen _
instance EncodeJson Screen where
  encodeJson = genericEncodeJson

instance DecodeJson Screen where
  decodeJson = genericDecodeJson

-- | 再送の表示。`until` は再送できる時刻 (ms)、`left` は残り秒。`limitedAt` は 1 時間の上限のときの「HH:MM」。
-- | `timer` は今動かしている秒読みの番号 (古い秒読みは捨てる)。
type Resend = { until :: Number, left :: Int, limitedAt :: Maybe String, timer :: Int }

-- | 2 段階認証で使える手段と、リカバリーコードの残り。
type SecondStepInfo = { totp :: Boolean, recovery :: Boolean, recoveryLeft :: Maybe Int }

type LoginForm =
  { email :: String
  , code :: String
  , screen :: Screen
  , resend :: Resend
  , secondStep :: SecondStepInfo
  -- | 画面のホスト (C-51 の注記)。コードを送ったときに入る
  , host :: String
  -- | 認証メールの差出人 (C-51)。BFF に設定があるときだけ届く
  , from :: Maybe String
  , invalid :: Boolean
  -- | 要求の番号。今の番号と違う応答は捨てる
  , seq :: Int
  }

emptyLoginForm :: LoginForm
emptyLoginForm =
  { email: ""
  , code: ""
  , screen: EmailScreen
  , resend: { until: 0.0, left: 0, limitedAt: Nothing, timer: 0 }
  , secondStep: { totp: false, recovery: false, recoveryLeft: Nothing }
  , host: ""
  , from: Nothing
  , invalid: false
  , seq: 0
  }

-- | 入口 (C-50) に戻す。進行中の要求と秒読みは番号を進めて捨てる。
resetLogin :: LoginForm -> LoginForm
resetLogin form = emptyLoginForm { seq = form.seq + 1, resend = emptyLoginForm.resend { timer = form.resend.timer + 1 } }

data SendState = Sent | WaitFor Int | LimitedUntil String

-- | `Delivered` の 2 つ目は差出人 (設定がなければ Nothing)
data SendOutcome = Delivered SendState (Maybe String) | Restart | SendFailed

data NextStep = Authorize | SecondStep SecondStepInfo | Unavailable | StartOver

data CodeOutcome = Accepted NextStep | WrongCode | CodeFailed

data SecondOutcome
  = SecondAccepted { resume :: Boolean }
  | SecondWrong
  | SecondRefused
  | SecondFailed

data ResumeOutcome = ResumeNext NextStep | ResumeNoSession | ResumeUnavailable

data PasskeyOutcome = PasskeyAccepted | PasskeyCancelled | PasskeyFailed

-- | 送信の応答を受けた時点の時刻 (ms) と画面のホスト。
type Clock = { now :: Number, host :: String }

data LoginMsg
  = SetEmail String
  | SetCode String
  | SubmitEmail
  | SendAgain
  | SendReturned Int Clock SendOutcome
  | Tick Int Number
  | SubmitCode
  | CodeReturned Int CodeOutcome
  | SubmitSecond
  | SecondReturned Int SecondOutcome
  | ShowSecondMethod SecondMethod
  | BackToEmail
  -- | `/login?error=` を開いた (OAuth の callback から戻った)
  | Arrived String
  | ResumeReturned Int ResumeOutcome
  -- | C-50 の「passkey でログイン」
  | UsePasskey
  | PasskeyReturned Int PasskeyOutcome

-- | 残り秒 (切り上げ)。
secondsLeft :: Number -> Number -> Int
secondsLeft until now = max 0 (ceil ((until - now) / 1000.0))

-- | 時刻を分に切り上げる (「HH:MM 以降」が上限の解除より前にならないように)。
ceilMinute :: Number -> Number
ceilMinute ms = toNumber (ceil (ms / 60000.0)) * 60000.0

countdownLabel :: Int -> String
countdownLabel left = "再送 " <> show (floor (toNumber left / 60.0)) <> ":" <> pad (left `mod` 60)
  where
  pad n = (if n < 10 then "0" else "") <> show n

resendLabel :: Resend -> String
resendLabel resend = case resend.limitedAt of
  Just _ -> "再送 制限中"
  Nothing -> if resend.left > 0 then countdownLabel resend.left else "再送"

canResend :: Resend -> Boolean
canResend resend = resend.limitedAt == Nothing && resend.left == 0

-- | `turtton@mail.example` → `t•••@mail.example`
maskEmail :: String -> String
maskEmail email = maybe email masked (indexOf (Pattern "@") email)
  where
  masked at = CodeUnits.take (min 1 at) email <> "•••" <> CodeUnits.drop at email
