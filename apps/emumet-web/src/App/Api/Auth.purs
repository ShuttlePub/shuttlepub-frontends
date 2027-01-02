module App.Api.Auth where

import Prelude

import App.Api.Client as Api
import App.Api.Client (ApiError(..))
import App.Login.Types (CodeOutcome(..), NextStep(..), ResumeOutcome(..), SecondMethod(..), SecondOutcome(..), SendOutcome(..), SendState(..))
import App.Signup.Types (SignupCodeOutcome(..), SignupSendOutcome(..), Then(..))
import Data.Argonaut.Core (Json, jsonEmptyObject)
import Data.Argonaut.Decode (class DecodeJson, JsonDecodeError(..), decodeJson)
import Data.Argonaut.Decode.Combinators ((.:), (.:?))
import Data.Argonaut.Encode.Combinators ((:=), (~>))
import Data.Array (elem)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..), fromMaybe)
import Effect.Aff (Aff)

-- | Session response from BFF (GET /auth/session)
newtype SessionResponse = SessionResponse { authenticated :: Boolean, username :: String }

instance DecodeJson SessionResponse where
  decodeJson json = do
    obj <- decodeJson json
    authenticated <- obj .: "authenticated"
    username <- obj .: "username"
    pure (SessionResponse { authenticated, username })

-- | 送信・再送の 200 (`{state, from?}` か `{restart: true}`)
newtype SendResponse = SendResponse SendOutcome

instance DecodeJson SendResponse where
  decodeJson json = do
    obj <- decodeJson json
    restart <- obj .:? "restart"
    if restart == Just true then pure (SendResponse Restart)
    else do
      state <- obj .: "state"
      from <- obj .:? "from"
      sent <- case state of
        "sent" -> pure Sent
        "wait" -> WaitFor <$> obj .: "after_secs"
        "limited" -> LimitedUntil <$> obj .: "retry_at"
        _ -> Left (UnexpectedValue json)
      pure (SendResponse (Delivered sent from))

-- | ログインの次の段 (`{next, second_step_methods?, recovery_codes_left?}`)
newtype NextResponse = NextResponse NextStep

instance DecodeJson NextResponse where
  decodeJson json = do
    obj <- decodeJson json
    next <- obj .: "next"
    methods <- fromMaybe [] <$> obj .:? "second_step_methods"
    recoveryLeft <- obj .:? "recovery_codes_left"
    NextResponse <$> case next of
      "authorize" -> pure Authorize
      "second_step" -> pure (SecondStep { totp: "totp" `elem` (methods :: Array String), recovery: "lookup_secret" `elem` methods, recoveryLeft })
      "unavailable" -> pure Unavailable
      "restart" -> pure StartOver
      _ -> Left (UnexpectedValue json)

-- | 2 段階認証の 200 (`{next: "authorize" | "resume"}`)
newtype SecondResponse = SecondResponse { resume :: Boolean }

instance DecodeJson SecondResponse where
  decodeJson json = do
    obj <- decodeJson json
    next <- obj .: "next"
    pure (SecondResponse { resume: next == "resume" })

emailBody :: String -> Json -> Json
emailBody email rest = "email" := email ~> rest

-- | POST /auth/login/code (再送は /auth/login/code/resend)
sendCode :: Boolean -> String -> Aff SendOutcome
sendCode resend email = do
  result <- Api.post (if resend then "/auth/login/code/resend" else "/auth/login/code") (emailBody email jsonEmptyObject)
  pure case result of
    Right (SendResponse outcome) -> outcome
    Left _ -> SendFailed

-- | POST /auth/login/code/verify。分けるのは 200・400・それ以外だけ (本文は読まない)
verifyCode :: String -> String -> Aff CodeOutcome
verifyCode email code = do
  result <- Api.post "/auth/login/code/verify" (emailBody email ("code" := code ~> jsonEmptyObject))
  pure case result of
    Right (NextResponse next) -> Accepted next
    Left (HttpError 400 _) -> WrongCode
    Left _ -> CodeFailed

-- | POST /auth/login/second-step
secondStep :: SecondMethod -> String -> Aff SecondOutcome
secondStep method code = do
  let
    name = case method of
      Totp -> "totp"
      RecoveryCode -> "lookup_secret"
  result <- Api.post "/auth/login/second-step" ("method" := name ~> "code" := code ~> jsonEmptyObject)
  pure case result of
    Right (SecondResponse accepted) -> SecondAccepted accepted
    Left (HttpError 400 _) -> SecondWrong
    Left (HttpError 409 _) -> SecondRefused
    Left _ -> SecondFailed

-- | GET /auth/login/next (OAuth から 2 段階認証に戻されたとき)
loginNext :: Aff ResumeOutcome
loginNext = do
  result <- Api.get "/auth/login/next"
  pure case result of
    Right (NextResponse next) -> ResumeNext next
    Left (HttpError 503 _) -> ResumeUnavailable
    Left _ -> ResumeNoSession

-- | GET /auth/session
checkSession :: Aff (Either ApiError SessionResponse)
checkSession = Api.get "/auth/session"

-- | POST /auth/logout
logout :: Aff (Either ApiError LogoutResponse)
logout = Api.post "/auth/logout" jsonEmptyObject

newtype LogoutResponse = LogoutResponse { loggedOut :: Boolean }

instance DecodeJson LogoutResponse where
  decodeJson json = do
    obj <- decodeJson json
    loggedOut <- obj .: "loggedOut"
    pure (LogoutResponse { loggedOut })

-- | 登録の送信の 200 (送信と同じ形に、Turnstile のサイトキーが足されることがある)
newtype SignupSendResponse = SignupSendResponse SignupSendOutcome

instance DecodeJson SignupSendResponse where
  decodeJson json = do
    SendResponse outcome <- decodeJson json
    obj <- decodeJson json
    siteKey <- obj .:? "site_key"
    SignupSendResponse <$> case outcome of
      Delivered state from -> pure (SignupDelivered state { from, siteKey })
      Restart -> pure SignupRestart
      SendFailed -> Left (UnexpectedValue json)

-- | POST /auth/registration/code (`then` が Nothing なら /auth/registration/code/resend)
sendRegistrationCode :: String -> Maybe String -> Aff SignupSendOutcome
sendRegistrationCode email chosen = do
  result <- case chosen of
    Just value -> Api.post "/auth/registration/code" (emailBody email ("then" := value ~> jsonEmptyObject))
    Nothing -> Api.post "/auth/registration/code/resend" (emailBody email jsonEmptyObject)
  pure case result of
    Right (SignupSendResponse outcome) -> outcome
    Left _ -> SignupSendFailed

-- | 登録の提出の 200 (`{next: "oauth", then}`)
newtype SignupVerifyResponse = SignupVerifyResponse Then

instance DecodeJson SignupVerifyResponse where
  decodeJson json = do
    obj <- decodeJson json
    chosen <- obj .: "then"
    SignupVerifyResponse <$> case chosen of
      "passkey" -> pure ThenPasskey
      "done" -> pure ThenDone
      _ -> Left (UnexpectedValue json)

-- | POST /auth/registration/code/verify。`botToken` は Turnstile の token (使わなければ空)
verifyRegistrationCode :: String -> String -> String -> Aff SignupCodeOutcome
verifyRegistrationCode email code botToken = do
  result <- Api.post "/auth/registration/code/verify" (emailBody email ("code" := code ~> "bot_token" := botToken ~> jsonEmptyObject))
  pure case result of
    Right (SignupVerifyResponse chosen) -> SignupAccepted chosen
    Left (HttpError 400 _) -> SignupWrongCode
    Left _ -> SignupCodeFailed

-- | passkey の options の 200 (`{options}`。Kratos の node の値そのまま)
newtype OptionsResponse = OptionsResponse String

instance DecodeJson OptionsResponse where
  decodeJson json = do
    obj <- decodeJson json
    OptionsResponse <$> obj .: "options"

-- | 本文を使わない 200
data Ignored = Ignored

instance DecodeJson Ignored where
  decodeJson _ = Right Ignored

passkeyOptions :: String -> Aff (Maybe String)
passkeyOptions url = do
  result <- Api.post url jsonEmptyObject
  pure case result of
    Right (OptionsResponse options) -> Just options
    Left _ -> Nothing

succeeded :: Either ApiError Ignored -> Boolean
succeeded = case _ of
  Right _ -> true
  Left _ -> false

-- | POST /auth/login/passkey/options
passkeyLoginOptions :: Aff (Maybe String)
passkeyLoginOptions = passkeyOptions "/auth/login/passkey/options"

-- | POST /auth/login/passkey。分けるのは 200 とそれ以外だけ
passkeyLogin :: String -> Aff Boolean
passkeyLogin credential = succeeded <$> Api.post "/auth/login/passkey" ("credential" := credential ~> jsonEmptyObject)

-- | POST /auth/passkey/options (設定の追加)
passkeyAddOptions :: Aff (Maybe String)
passkeyAddOptions = passkeyOptions "/auth/passkey/options"

-- | POST /auth/passkey
addPasskey :: String -> String -> Aff Boolean
addPasskey credential name = succeeded <$> Api.post "/auth/passkey" ("credential" := credential ~> "name" := name ~> jsonEmptyObject)

-- | GET /auth/assurance のうち、C-55 の帯に使うリカバリーコードの残り (分からなければ Nothing)
newtype RecoveryResponse = RecoveryResponse (Maybe Int)

instance DecodeJson RecoveryResponse where
  decodeJson json = do
    obj <- decodeJson json
    RecoveryResponse <$> obj .:? "recovery_codes_left"

recoveryCodesLeft :: Aff (Maybe Int)
recoveryCodesLeft = do
  result <- Api.get "/auth/assurance"
  pure case result of
    Right (RecoveryResponse left) -> left
    Left _ -> Nothing
