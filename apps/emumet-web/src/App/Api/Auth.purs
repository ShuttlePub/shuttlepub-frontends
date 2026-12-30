module App.Api.Auth where

import Prelude

import App.Api.Client as Api
import App.Api.Client (ApiError(..))
import App.Login.Types (CodeOutcome(..), NextStep(..), ResumeOutcome(..), SecondMethod(..), SecondOutcome(..), SendOutcome(..), SendState(..))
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
  let name = case method of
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
