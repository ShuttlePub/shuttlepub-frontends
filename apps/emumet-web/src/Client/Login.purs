-- | ログインの画面の遷移 (計画 2.10 のログインの行 S1〜S5・V1〜V3・T1・T3〜T5・N1〜N5・Q1・Q2)。
module Client.Login (updateLogin) where

import Prelude

import App.Api.Auth as Auth
import App.Login.Time (hourMinute, parseIsoMs)
import App.Login.Types (CodeOutcome(..), LoginMsg(..), NextStep(..), PasskeyOutcome(..), ResumeOutcome(..), Screen(..), SecondMethod(..), SecondOutcome(..), SendOutcome(..), SendState(..), canResend, ceilMinute, resetLogin, secondsLeft)
import App.Message (Message(..))
import App.Model (Model)
import App.ReturnTo (currentReturnTo, currentViaCreate, oauthStartUrl, resumeUrl)
import App.Route (Route(..))
import App.View.Login (retryText, unavailableText)
import Client.Clock (readClock)
import Client.Navigation (_navigateToUrl)
import Client.WebAuthn as WebAuthn
import Data.Int (toNumber)
import Data.Maybe (Maybe(..))
import Data.String.Common (trim)
import Data.Time.Duration (Milliseconds(..))
import Data.Tuple (Tuple(..))
import Effect.Aff (Aff, delay)
import Effect.Class (liftEffect)
import Flame (noMessages)

type Result = Tuple Model (Array (Aff (Maybe Message)))

-- | ログイン画面にいないときの操作と応答は捨てる。要求の応答は、番号が今のものだけを使う
updateLogin :: Model -> LoginMsg -> Result
updateLogin model msg
  | model.route /= Just Login = noMessages model
  | otherwise =
      let
        form = model.loginForm
        set next = model { loginForm = next }
        busy = model.savePending
        -- 要求を始める: 番号を進め、帯と誤りの表示を消す
        begin request =
          let
            seq = form.seq + 1
          in
            Tuple (model { loginForm = form { seq = seq, invalid = false }, savePending = true, errorMessage = Nothing }) [ request seq ]
        current seq apply = if seq == form.seq then apply (model { savePending = false }) else noMessages model
      in
        case msg of
          SetEmail email -> noMessages $ set form { email = email }
          SetCode code -> noMessages $ set form { code = code }

          SubmitEmail ->
            if busy || form.screen /= EmailScreen || trim form.email == "" then noMessages model
            else begin \seq -> send seq false (trim form.email)

          SendAgain ->
            if busy || form.screen /= CodeScreen || not (canResend form.resend) then noMessages model
            else begin \seq -> send seq true (trim form.email)

          SendReturned seq clock outcome -> current seq \m -> case outcome of
            Delivered state from -> delivered m clock state from
            Restart -> startOver m retryText
            SendFailed -> noMessages m { errorMessage = Just retryText }

          Tick timer now ->
            if timer /= form.resend.timer || form.screen /= CodeScreen then noMessages model
            else
              let
                left = secondsLeft form.resend.until now
                resend = form.resend { left = left, limitedAt = if left == 0 then Nothing else form.resend.limitedAt }
              in
                Tuple (set form { resend = resend }) (if left > 0 then [ tick timer ] else [])

          SubmitCode ->
            if busy || form.screen /= CodeScreen || trim form.code == "" then noMessages model
            else begin \seq -> Just <<< SignIn <<< CodeReturned seq <$> Auth.verifyCode (trim form.email) (trim form.code)

          CodeReturned seq outcome -> current seq \m -> case outcome of
            Accepted Authorize -> leave m false
            Accepted next -> advance m next
            WrongCode -> noMessages m { loginForm = form { invalid = true } }
            CodeFailed -> noMessages m { errorMessage = Just retryText }

          SubmitSecond -> case form.screen of
            SecondScreen method | not busy && trim form.code /= "" ->
              begin \seq -> Just <<< SignIn <<< SecondReturned seq <$> Auth.secondStep method (trim form.code)
            _ -> noMessages model

          SecondReturned seq outcome -> current seq \m -> case outcome of
            SecondAccepted accepted -> leave m accepted.resume
            SecondWrong -> noMessages m { loginForm = form { invalid = true } }
            SecondRefused -> startOver m retryText
            SecondFailed -> noMessages m { errorMessage = Just retryText }

          ShowSecondMethod method ->
            if busy then noMessages model
            else noMessages (set form { screen = SecondScreen method, code = "", invalid = false }) { errorMessage = Nothing }

          BackToEmail ->
            noMessages (set (resetLogin form) { email = form.email }) { errorMessage = Nothing, savePending = false }

          Arrived error -> case error of
            "second_step_required" -> begin \seq -> Just <<< SignIn <<< ResumeReturned seq <$> Auth.loginNext
            "token_exchange_failed" -> noMessages model { errorMessage = Just unavailableText }
            "token_exchange_error" -> noMessages model { errorMessage = Just unavailableText }
            "assurance_unavailable" -> noMessages model { errorMessage = Just unavailableText }
            _ -> noMessages model { errorMessage = Just retryText }

          ResumeReturned seq outcome -> current seq \m -> case outcome of
            -- 別のタブで 2 段階認証を済ませていた場合などは、拒まれた認可の戻り先でやり直す
            ResumeNext Authorize -> leave m true
            ResumeNext next -> advance m next
            ResumeNoSession -> startOver m retryText
            ResumeUnavailable -> startOver m unavailableText

          UsePasskey ->
            if busy || form.screen /= EmailScreen then noMessages model
            else begin \seq -> Just <<< SignIn <<< PasskeyReturned seq <$> usePasskey

          PasskeyReturned seq outcome -> current seq \m -> case outcome of
            PasskeyAccepted -> leave m false
            PasskeyCancelled -> noMessages m
            PasskeyFailed -> noMessages m { errorMessage = Just retryText }

send :: Int -> Boolean -> String -> Aff (Maybe Message)
send seq resend email = do
  outcome <- Auth.sendCode resend email
  clock <- liftEffect readClock
  pure $ Just $ SignIn $ SendReturned seq clock outcome

tick :: Int -> Aff (Maybe Message)
tick timer = do
  delay (Milliseconds 1000.0)
  clock <- liftEffect readClock
  pure $ Just $ SignIn $ Tick timer clock.now

-- | 送った後 (C-51)。再送のときは入力を残す
delivered :: Model -> { now :: Number, host :: String } -> SendState -> Maybe String -> Result
delivered model clock state from =
  let
    form = model.loginForm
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
      { screen = CodeScreen
      , code = if form.screen == CodeScreen then form.code else ""
      , host = clock.host
      , from = from
      , invalid = false
      , resend = { until: limit.until, left, limitedAt: if left == 0 then Nothing else limit.limitedAt, timer }
      }
  in
    Tuple (model { loginForm = next, errorMessage = Nothing }) (if left > 0 then [ tick timer ] else [])

startOver :: Model -> String -> Result
startOver model banner =
  noMessages model { loginForm = (resetLogin model.loginForm) { email = model.loginForm.email }, errorMessage = Just banner }

advance :: Model -> NextStep -> Result
advance model = case _ of
  SecondStep info | info.totp || info.recovery ->
    noMessages model
      { loginForm = model.loginForm { screen = SecondScreen (if info.totp then Totp else RecoveryCode), secondStep = info, code = "", invalid = false }
      , errorMessage = Nothing
      }
  SecondStep _ -> startOver model unavailableText
  Unavailable -> startOver model unavailableText
  StartOver -> startOver model retryText
  Authorize -> leave model false

-- | 認可へ進む (ページを読み直す)。`resume` は 2 段階認証で拒まれた認可のやり直し
leave :: Model -> Boolean -> Result
leave model resume =
  Tuple (model { loginForm = resetLogin model.loginForm, errorMessage = Nothing, savePending = false })
    [ liftEffect go $> Nothing ]
  where
  go =
    if resume then _navigateToUrl resumeUrl
    else do
      returnTo <- currentReturnTo
      viaCreate <- currentViaCreate
      _navigateToUrl (oauthStartUrl returnTo viaCreate)

-- | options → ブラウザの passkey の画面 → 提出 (P1〜P4)
usePasskey :: Aff PasskeyOutcome
usePasskey = Auth.passkeyLoginOptions >>= case _ of
  Nothing -> pure PasskeyFailed
  Just options -> WebAuthn.getPasskey options >>= case _ of
    Nothing -> pure PasskeyCancelled
    Just credential -> Auth.passkeyLogin credential <#> if _ then PasskeyAccepted else PasskeyFailed
