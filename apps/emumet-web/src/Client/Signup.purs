-- | 新規登録の画面の遷移 (計画 2.10 の登録・passkey の行 S1〜S5・V1・V2・V4・P1〜P4)。
module Client.Signup (updateSignup) where

import Prelude

import App.Api.Auth as Auth
import App.Login.Time (hourMinute, parseIsoMs)
import App.Login.Types (SendState(..), canResend, ceilMinute, secondsLeft)
import App.Message (Message(..))
import App.Model (Model)
import App.Route (Route(..))
import App.Signup.Types (PasskeyAddOutcome(..), SignupCodeOutcome(..), SignupMsg(..), SignupScreen(..), SignupSendOutcome(..), Then(..), resetSignup, thenValue)
import App.View.Login (retryText)
import Client.Clock (readClock)
import Client.Navigation (_navigateToUrl)
import Client.Turnstile as Turnstile
import Client.WebAuthn as WebAuthn
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), isJust, maybe)
import Data.String.Common (trim)
import Data.Time.Duration (Milliseconds(..))
import Data.Tuple (Tuple(..))
import Effect.Aff (Aff, delay)
import Effect.Class (liftEffect)
import Flame (noMessages)

type Result = Tuple Model (Array (Aff (Maybe Message)))

-- | 操作した画面にいないときの操作と応答は捨てる。要求の応答は、番号が今のものだけを使う
updateSignup :: Model -> SignupMsg -> Result
updateSignup model msg = case msg of
  PasskeyNameOpened _ -> passkeyName model msg
  SetPasskeyName _ -> passkeyName model msg
  AddPasskey -> passkeyName model msg
  PasskeyAddReturned _ _ -> passkeyName model msg
  _ | model.route == Just Signup -> signup model msg
  _ -> noMessages model

signup :: Model -> SignupMsg -> Result
signup model msg =
  let
    form = model.signupForm
    set next = model { signupForm = next }
    busy = model.savePending
    begin request =
      let
        seq = form.seq + 1
      in
        Tuple (model { signupForm = form { seq = seq, invalid = false }, savePending = true, errorMessage = Nothing }) [ request seq ]
    current seq apply = if seq == form.seq then apply (model { savePending = false }) else noMessages model
  in
    case msg of
      SetSignupEmail email -> noMessages $ set form { email = email }
      SetSignupCode code -> noMessages $ set form { code = code }

      SubmitSignupEmail chosen ->
        if busy || form.screen /= SignupEmail || trim form.email == "" then noMessages model
        else begin \seq -> send seq chosen false (trim form.email)

      SignupSendAgain -> case form.screen of
        SignupCode chosen | not busy && canResend form.resend -> begin \seq -> send seq chosen true (trim form.email)
        _ -> noMessages model

      SignupSendReturned seq chosen clock outcome -> current seq \m -> case outcome of
        SignupDelivered state extra -> delivered m clock chosen state extra
        SignupRestart -> noMessages m { signupForm = (resetSignup form) { email = form.email }, errorMessage = Just retryText }
        SignupSendFailed -> noMessages m { errorMessage = Just retryText }

      SignupTick timer now -> case form.screen of
        SignupCode _ | timer == form.resend.timer ->
          let
            left = secondsLeft form.resend.until now
            resend = form.resend { left = left, limitedAt = if left == 0 then Nothing else form.resend.limitedAt }
          in
            Tuple (set form { resend = resend }) (if left > 0 then [ tick timer ] else [])
        _ -> noMessages model

      SubmitSignupCode -> case form.screen of
        SignupCode _ | not busy && trim form.code /= "" ->
          begin \seq -> Just <<< SignUp <<< SignupCodeReturned seq <$> verify form.siteKey (trim form.email) (trim form.code)
        _ -> noMessages model

      SignupCodeReturned seq outcome -> current seq \m -> case outcome of
        SignupAccepted next -> leave m next
        SignupWrongCode -> noMessages m { signupForm = form { invalid = true } }
        SignupCodeFailed -> noMessages m { errorMessage = Just retryText }

      BackToSignupEmail ->
        noMessages (set (resetSignup form) { email = form.email }) { errorMessage = Nothing, savePending = false }

      _ -> noMessages model

-- | 送信。初回と再送の違いは、行き先の選択を付けるかだけ
send :: Int -> Then -> Boolean -> String -> Aff (Maybe Message)
send seq chosen resend email = do
  outcome <- Auth.sendRegistrationCode email (if resend then Nothing else Just (thenValue chosen))
  clock <- liftEffect readClock
  pure $ Just $ SignUp $ SignupSendReturned seq chosen clock outcome

tick :: Int -> Aff (Maybe Message)
tick timer = do
  delay (Milliseconds 1000.0)
  clock <- liftEffect readClock
  pure $ Just $ SignUp $ SignupTick timer clock.now

-- | 送った後 (C-61・C-66)。再送のときは入力を残す
delivered :: Model -> { now :: Number, host :: String } -> Then -> SendState -> { from :: Maybe String, siteKey :: Maybe String } -> Result
delivered model clock chosen state extra =
  let
    form = model.signupForm
    timer = form.resend.timer + 1
    limit = case state of
      Sent -> { until: clock.now + 60000.0, limitedAt: Nothing }
      WaitFor secs -> { until: clock.now + 1000.0 * toNumber secs, limitedAt: Nothing }
      LimitedUntil iso ->
        let
          until = ceilMinute (parseIsoMs iso)
        in
          { until, limitedAt: Just (hourMinute until) }
    left = secondsLeft limit.until clock.now
    next = form
      { screen = SignupCode chosen
      , code = if form.screen == SignupEmail then "" else form.code
      , from = extra.from
      , siteKey = extra.siteKey
      , invalid = false
      , resend = { until: limit.until, left, limitedAt: if left == 0 then Nothing else limit.limitedAt, timer }
      }
  in
    Tuple (model { signupForm = next, errorMessage = Nothing }) (if left > 0 then [ tick timer ] else [])

-- | BOT の確認が有効なら、提出の直前に token を取る。取れなければ提出しない (コードは使える)
verify :: Maybe String -> String -> String -> Aff SignupCodeOutcome
verify siteKey email code = case siteKey of
  Nothing -> Auth.verifyRegistrationCode email code ""
  Just key -> Turnstile.token key >>= maybe (pure SignupCodeFailed) (Auth.verifyRegistrationCode email code)

-- | 登録できたら認可へ進み (ページを読み直す)、戻り先で passkey の名前か完了の画面を開く
leave :: Model -> Then -> Result
leave model next =
  Tuple (model { signupForm = resetSignup model.signupForm, errorMessage = Nothing, savePending = false })
    [ liftEffect (_navigateToUrl url) $> Nothing ]
  where
  url = "/auth/oauth/start?return_to=" <> case next of
    ThenPasskey -> "/signup/passkey"
    ThenDone -> "/signup/done"

-- | C-62〜C-64。名前を先に決めて、それからブラウザの passkey の画面を出す
passkeyName :: Model -> SignupMsg -> Result
passkeyName model msg
  | model.route /= Just SignupPasskey = noMessages model
  | otherwise =
      let
        form = model.passkeyForm
        set next = model { passkeyForm = next }
      in
        case msg of
          -- 端末の名前が届く前に入力していたら、上書きしない
          PasskeyNameOpened name -> noMessages $ if form.name == "" then set form { name = name } else model
          SetPasskeyName name -> noMessages $ set form { name = name }

          AddPasskey ->
            if model.savePending || isJust form.added || trim form.name == "" then noMessages model
            else
              let
                seq = form.seq + 1
              in
                Tuple (model { passkeyForm = form { seq = seq }, savePending = true, errorMessage = Nothing })
                  [ Just <<< SignUp <<< PasskeyAddReturned seq <$> addPasskey (trim form.name) ]

          PasskeyAddReturned seq outcome
            | seq /= form.seq -> noMessages model
            | otherwise -> noMessages case outcome of
                PasskeyAdded name -> model { passkeyForm = form { added = Just name }, savePending = false }
                PasskeyAddCancelled -> model { savePending = false }
                PasskeyAddFailed -> model { savePending = false, errorMessage = Just retryText }

          _ -> noMessages model

addPasskey :: String -> Aff PasskeyAddOutcome
addPasskey name = Auth.passkeyAddOptions >>= case _ of
  Nothing -> pure PasskeyAddFailed
  Just options -> WebAuthn.createPasskey options >>= case _ of
    Nothing -> pure PasskeyAddCancelled
    Just credential -> Auth.addPasskey credential name <#> if _ then PasskeyAdded name else PasskeyAddFailed
