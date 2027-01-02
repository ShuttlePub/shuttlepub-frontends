-- | 新規登録の状態と応答。/signup (C-60 メール・C-61 と C-66 コード)、/signup/passkey (C-62 名前・C-63 ブラウザの画面・
-- | C-64 できました)、/signup/done (C-65)。判定は BFF の応答だけを使う。
module App.Signup.Types where

import Prelude

import App.Login.Types (Clock, Resend, SendState, emptyLoginForm)
import Data.Argonaut.Decode (class DecodeJson)
import Data.Argonaut.Decode.Generic (genericDecodeJson)
import Data.Argonaut.Encode (class EncodeJson)
import Data.Argonaut.Encode.Generic (genericEncodeJson)
import Data.Generic.Rep (class Generic)
import Data.Maybe (Maybe(..))

-- | C-60 の選択。`ThenPasskey` は登録の後に passkey を足す (C-61→C-62)、`ThenDone` は完了 (C-66→C-65)。
data Then = ThenPasskey | ThenDone

derive instance Eq Then
derive instance Generic Then _
instance EncodeJson Then where
  encodeJson = genericEncodeJson

instance DecodeJson Then where
  decodeJson = genericDecodeJson

thenValue :: Then -> String
thenValue = case _ of
  ThenPasskey -> "passkey"
  ThenDone -> "done"

data SignupScreen = SignupEmail | SignupCode Then

derive instance Eq SignupScreen
derive instance Generic SignupScreen _
instance EncodeJson SignupScreen where
  encodeJson = genericEncodeJson

instance DecodeJson SignupScreen where
  decodeJson = genericDecodeJson

type SignupForm =
  { email :: String
  , code :: String
  , screen :: SignupScreen
  , resend :: Resend
  , from :: Maybe String
  -- | Turnstile のサイトキー (設定があるときだけ送信の応答に入る)
  , siteKey :: Maybe String
  , invalid :: Boolean
  -- | 要求の番号。今の番号と違う応答は捨てる
  , seq :: Int
  }

emptySignupForm :: SignupForm
emptySignupForm =
  { email: ""
  , code: ""
  , screen: SignupEmail
  , resend: emptyLoginForm.resend
  , from: Nothing
  , siteKey: Nothing
  , invalid: false
  , seq: 0
  }

-- | 入口 (C-60) に戻す。進行中の要求と秒読みは番号を進めて捨てる。
resetSignup :: SignupForm -> SignupForm
resetSignup form = emptySignupForm { seq = form.seq + 1, resend = emptySignupForm.resend { timer = form.resend.timer + 1 } }

-- | passkey の名前 (C-62)。`added` は追加できた名前で、あれば C-64 を出す
type PasskeyForm = { name :: String, added :: Maybe String, seq :: Int }

emptyPasskeyForm :: PasskeyForm
emptyPasskeyForm = { name: "", added: Nothing, seq: 0 }

data SignupSendOutcome
  = SignupDelivered SendState { from :: Maybe String, siteKey :: Maybe String }
  | SignupRestart
  | SignupSendFailed

data SignupCodeOutcome = SignupAccepted Then | SignupWrongCode | SignupCodeFailed

data PasskeyAddOutcome = PasskeyAdded String | PasskeyAddCancelled | PasskeyAddFailed

data SignupMsg
  = SetSignupEmail String
  | SetSignupCode String
  | SubmitSignupEmail Then
  | SignupSendAgain
  -- | 2 つ目は C-60 の選択
  | SignupSendReturned Int Then Clock SignupSendOutcome
  | SignupTick Int Number
  | SubmitSignupCode
  | SignupCodeReturned Int SignupCodeOutcome
  | BackToSignupEmail
  -- | /signup/passkey を開いた (端末の名前を初期値にする)
  | PasskeyNameOpened String
  | SetPasskeyName String
  | AddPasskey
  | PasskeyAddReturned Int PasskeyAddOutcome
