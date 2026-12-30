-- | ログインの画面の遷移 (計画 2.10 のログインの行。S1〜S5・V1〜V3・T1・T3〜T5・N1〜N5・Q1・Q2) と表示 (A2a-U (vii))。
module Test.LoginSpec where

import Prelude

import App.Login.Types (CodeOutcome(..), LoginMsg(..), NextStep(..), ResumeOutcome(..), Screen(..), SecondMethod(..), SecondOutcome(..), SendOutcome(..), SendState(..), ceilMinute, countdownLabel, emptyLoginForm, maskEmail, resendLabel, secondsLeft)
import App.Message (Message(..))
import App.Model (Model, pageForMaybeRoute)
import App.Route (Route(..))
import App.View.Login as Login
import Client.Update (mkUpdate)
import Data.Array (length)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Data.Tuple (fst, snd)
import Effect (Effect)
import Flame.Renderer.String as FRS
import Test.UpdateSpec as UpdateSpec
import Test.Util (check)
import Unsafe.Coerce (unsafeCoerce)

step :: Model -> Message -> Model
step model message = fst (mkUpdate (unsafeCoerce unit) model message)

-- | 要求・秒読み・ページの移動の数
effects :: Model -> Message -> Int
effects model message = length (snd (mkUpdate (unsafeCoerce unit) model message))

on :: Model -> LoginMsg -> Model
on model = step model <<< SignIn

clock :: { now :: Number, host :: String }
clock = { now: 1000000.0, host: "emumet.example" }

retry :: Maybe String
retry = Just Login.retryText

unavailable :: Maybe String
unavailable = Just Login.unavailableText

-- | C-50 (メールを入力済み)
entry :: Model
entry = UpdateSpec.base
  { route = Just Login
  , page = pageForMaybeRoute (Just Login)
  , session = Nothing
  , loginForm = emptyLoginForm { email = "turtton@mail.example" }
  }

-- | 送信中
sending :: Model
sending = entry `on` SubmitEmail

-- | C-51 (送った直後)
code :: Model
code = sending `on` SendReturned sending.loginForm.seq clock (Delivered Sent Nothing)

-- | C-51 で 6 桁を入れて提出中
verifying :: Model
verifying = (code `on` SetCode "123456") `on` SubmitCode

verified :: NextStep -> Model
verified next = verifying `on` CodeReturned verifying.loginForm.seq (Accepted next)

both :: NextStep
both = SecondStep { totp: true, recovery: true, recoveryLeft: Just 9 }

-- | C-53 で提出中
secondSending :: Model
secondSending = (verified both `on` SetCode "654321") `on` SubmitSecond

second :: SecondOutcome -> Model
second outcome = secondSending `on` SecondReturned secondSending.loginForm.seq outcome

-- | `/login?error=second_step_required` を開き、次の段を問い合わせ中
resuming :: Model
resuming = entry `on` Arrived "second_step_required"

resumed :: ResumeOutcome -> Model
resumed outcome = resuming `on` ResumeReturned resuming.loginForm.seq outcome

shows :: String -> Screen -> Maybe String -> Model -> Effect Unit
shows name screen banner model =
  check name { screen: show' screen, banner } { screen: show' model.loginForm.screen, banner: model.errorMessage }
  where
  show' = case _ of
    EmailScreen -> "C-50"
    CodeScreen -> "C-51"
    SecondScreen Totp -> "C-53"
    SecondScreen RecoveryCode -> "C-54"

render :: Model -> Effect String
render model = FRS.render (Login.view model.loginForm model.errorMessage model.savePending)

contain :: String -> String -> String -> Effect Unit
contain name html text = check name true (contains (Pattern text) html)

absent :: String -> String -> String -> Effect Unit
absent name html text = check name false (contains (Pattern text) html)

resendOf :: Model -> String
resendOf model = resendLabel model.loginForm.resend

run :: Effect Unit
run = do
  -- 表示 (A2a-U (vii))
  check "59 s" "再送 0:59" (countdownLabel (secondsLeft 59000.0 0.0))
  check "60 s" "再送 1:00" (countdownLabel (secondsLeft 60000.0 0.0))
  check "61 s" "再送 1:01" (countdownLabel (secondsLeft 61000.0 0.0))
  check "a partial second rounds up" 1 (secondsLeft 1001.0 1000.0)
  check "a time past the limit rounds up to the next minute" 120000.0 (ceilMinute 60001.0)
  check "a whole minute stays" 60000.0 (ceilMinute 60000.0)
  check "the address is masked" "t•••@mail.example" (maskEmail "turtton@mail.example")

  -- S1・S2
  check "submitting the address sends one request" 1 (effects entry (SignIn SubmitEmail))
  check "a second submit while sending does nothing" 0 (effects sending (SignIn SubmitEmail))
  check "an empty address is not sent" 0 (effects (entry { loginForm = emptyLoginForm }) (SignIn SubmitEmail))
  shows "S1 sent -> C-51" CodeScreen Nothing code
  check "S1 sent counts 60 s" "再送 1:00" (resendOf code)
  let waiting = sending `on` SendReturned sending.loginForm.seq clock (Delivered (WaitFor 42) Nothing)
  shows "S1 wait -> C-51" CodeScreen Nothing waiting
  check "S1 wait counts the given seconds" "再送 0:42" (resendOf waiting)
  let limited = sending `on` SendReturned sending.loginForm.seq clock (Delivered (LimitedUntil "1970-01-01T00:20:00.200Z") Nothing)
  shows "S1 limited -> C-51" CodeScreen Nothing limited
  check "S1 limited shows 制限中" "再送 制限中" (resendOf limited)
  check "S1 limited ends on the next whole minute" 1260000.0 limited.loginForm.resend.until
  limitedHtml <- render limited
  contain "S1 limited notes the time" limitedHtml "以降にもう一度お試しください"
  let failed = sending `on` SendReturned sending.loginForm.seq clock SendFailed
  shows "S2 failure stays on C-50" EmailScreen retry failed
  check "S2 keeps the address" "turtton@mail.example" failed.loginForm.email
  shows "a late answer of an older request is ignored" EmailScreen Nothing ((sending `on` BackToEmail) `on` SendReturned sending.loginForm.seq clock (Delivered Sent Nothing))

  -- 秒読み
  let
    timer = code.loginForm.resend.timer
    half = code `on` Tick timer (clock.now + 30000.0)
    done = code `on` Tick timer (clock.now + 60000.0)
  check "the countdown goes down" "再送 0:30" (resendOf half)
  check "the countdown goes on" 1 (effects code (SignIn (Tick timer (clock.now + 30000.0))))
  check "the countdown ends" "再送" (resendOf done)
  check "no tick after the end" 0 (effects code (SignIn (Tick timer (clock.now + 60000.0))))
  check "an old countdown is dropped" 0 (effects code (SignIn (Tick (timer - 1) clock.now)))
  check "the limit is lifted at its time" "再送" (resendOf (limited `on` Tick limited.loginForm.resend.timer 1260000.0))
  check "resend is not sent during the countdown" 0 (effects code (SignIn SendAgain))
  check "resend is not sent while limited" 0 (effects limited (SignIn SendAgain))

  -- S3〜S5
  let
    resending = (done `on` SetCode "12") `on` SendAgain
    answer outcome = resending `on` SendReturned resending.loginForm.seq clock outcome
  check "resend sends one request" 1 (effects done (SignIn SendAgain))
  shows "S3 stays on C-51" CodeScreen Nothing (answer (Delivered Sent Nothing))
  check "S3 keeps the input" "12" (answer (Delivered Sent Nothing)).loginForm.code
  shows "S4 restart -> C-50" EmailScreen retry (answer Restart)
  shows "S5 failure stays on C-51" CodeScreen retry (answer SendFailed)
  check "S5 keeps the input" "12" (answer SendFailed).loginForm.code

  -- V1〜V3
  let
    wrong = verifying `on` CodeReturned verifying.loginForm.seq WrongCode
    broken = verifying `on` CodeReturned verifying.loginForm.seq CodeFailed
  shows "V1 wrong code stays without a banner" CodeScreen Nothing wrong
  check "V1 marks the code as wrong" true wrong.loginForm.invalid
  check "V1 keeps the input" "123456" wrong.loginForm.code
  shows "V2 failure stays" CodeScreen retry broken
  check "V2 keeps the input" "123456" broken.loginForm.code
  check "V3 authorize leaves the page" 1 (effects verifying (SignIn (CodeReturned verifying.loginForm.seq (Accepted Authorize))))
  shows "V3 second_step -> C-53" (SecondScreen Totp) Nothing (verified both)
  shows "V3 recovery only -> C-54" (SecondScreen RecoveryCode) Nothing (verified (SecondStep { totp: false, recovery: true, recoveryLeft: Just 2 }))
  shows "V3 unavailable -> C-50" EmailScreen unavailable (verified Unavailable)
  shows "V3 restart -> C-50" EmailScreen retry (verified StartOver)

  -- T1・T3〜T5
  check "T1 authorize leaves the page" 1 (effects secondSending (SignIn (SecondReturned secondSending.loginForm.seq (SecondAccepted { resume: false }))))
  check "T1 resume leaves the page" 1 (effects secondSending (SignIn (SecondReturned secondSending.loginForm.seq (SecondAccepted { resume: true }))))
  shows "T3 wrong code stays" (SecondScreen Totp) Nothing (second SecondWrong)
  check "T3 marks the code as wrong" true (second SecondWrong).loginForm.invalid
  shows "T4 refused -> C-50" EmailScreen retry (second SecondRefused)
  shows "T5 failure stays" (SecondScreen Totp) retry (second SecondFailed)
  shows "C-53 -> C-54" (SecondScreen RecoveryCode) Nothing (verified both `on` ShowSecondMethod RecoveryCode)

  -- N1〜N5
  check "N arriving with second_step_required asks for the next step" 1 (effects entry (SignIn (Arrived "second_step_required")))
  shows "N1 second_step -> C-53" (SecondScreen Totp) Nothing (resumed (ResumeNext both))
  check "N2 authorize leaves the page" 1 (effects resuming (SignIn (ResumeReturned resuming.loginForm.seq (ResumeNext Authorize))))
  shows "N3 unavailable" EmailScreen unavailable (resumed (ResumeNext Unavailable))
  shows "N4 restart" EmailScreen retry (resumed (ResumeNext StartOver))
  shows "N5 401 or network" EmailScreen retry (resumed ResumeNoSession)
  shows "N5 503" EmailScreen unavailable (resumed ResumeUnavailable)

  -- Q1・Q2
  for_ [ "login_required", "invalid_state", "state_expired", "missing_params", "subject_mismatch", "access_denied" ] \error ->
    shows ("Q1 " <> error) EmailScreen retry (entry `on` Arrived error)
  for_ [ "token_exchange_failed", "token_exchange_error", "assurance_unavailable" ] \error ->
    shows ("Q2 " <> error) EmailScreen unavailable (entry `on` Arrived error)

  -- 画面の中身
  entryHtml <- render entry
  absent "C-50 has no password field" entryHtml "type=\"password\""
  contain "C-50 sends a code" entryHtml "コードを送る"
  codeHtml <- render code
  contain "C-51 notes the host" codeHtml "このコードは Emumet (emumet.example) の画面にだけ入力してください"
  contain "C-51 labels the masked address" codeHtml "t•••@mail.example に届いた 6 桁"
  absent "C-51 has no step dots" codeHtml "手順"
  absent "C-51 without a configured sender has no sender line" codeHtml " から<"
  withSenderHtml <- render (sending `on` SendReturned sending.loginForm.seq clock (Delivered Sent (Just "Emumet <no-reply@emumet.example>")))
  contain "C-51 shows the configured sender" withSenderHtml "Emumet &lt;no-reply@emumet.example&gt;</span> から"
  contain "C-51 keeps the host note with a sender" withSenderHtml "このコードは Emumet (emumet.example) の画面にだけ入力してください"
  totpHtml <- render (verified both)
  contain "C-53 shows the step" totpHtml "手順 2/2"
  contain "C-53 offers recovery codes" totpHtml "リカバリーコードを使う"
  lowHtml <- render (verified (SecondStep { totp: false, recovery: true, recoveryLeft: Just 3 }))
  contain "C-54 warns at 3 or less" lowHtml "残り 3 · ログイン後に再発行をおすすめします"
  absent "C-54 without TOTP offers no authenticator" lowHtml "認証アプリのコードを使う"
  enoughHtml <- render (verified both `on` ShowSecondMethod RecoveryCode)
  contain "C-54 shows the count" enoughHtml "使ったコードは無効になります · 残り 9"
  absent "C-54 does not warn above 3" enoughHtml "再発行をおすすめします"
  contain "C-54 with TOTP offers the authenticator" enoughHtml "認証アプリのコードを使う"
