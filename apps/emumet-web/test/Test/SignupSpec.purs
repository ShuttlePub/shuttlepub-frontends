-- | 新規登録・passkey の画面の遷移 (計画 2.10 の登録・passkey の行。S1〜S5・V1・V2・V4・P1〜P4) と C-55 の帯。
-- | 登録済みのアドレスは BFF が同じ応答にするので、ここでは分けない (bff/auth-registration.test.ts)。
module Test.SignupSpec where

import Prelude

import App.Login.Types (LoginMsg(..), PasskeyOutcome(..), SendState(..), resendLabel)
import App.Message (Message(..))
import App.Model (Model, pageForMaybeRoute)
import App.Route (Route(..))
import App.Signup.Types (PasskeyAddOutcome(..), SignupCodeOutcome(..), SignupMsg(..), SignupScreen(..), SignupSendOutcome(..), Then(..), emptySignupForm)
import App.View (view)
import App.View.Accounts as Accounts
import App.View.Login as Login
import App.View.PasskeyName as PasskeyName
import App.View.Signup as Signup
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

on :: Model -> SignupMsg -> Model
on model = step model <<< SignUp

clock :: { now :: Number, host :: String }
clock = { now: 1000000.0, host: "emumet.example" }

retry :: Maybe String
retry = Just Login.retryText

delivered :: SendState -> SignupSendOutcome
delivered state = SignupDelivered state { from: Nothing, siteKey: Nothing }

-- | C-60 (メールを入力済み)
entry :: Model
entry = UpdateSpec.base
  { route = Just Signup
  , page = pageForMaybeRoute (Just Signup)
  , session = Nothing
  , signupForm = emptySignupForm { email = "turtton@mail.example" }
  }

sending :: Then -> Model
sending chosen = entry `on` SubmitSignupEmail chosen

-- | C-61 (passkey で作る) か C-66 (メールで作る)
codeScreen :: Then -> Model
codeScreen chosen =
  let
    model = sending chosen
  in
    model `on` SignupSendReturned model.signupForm.seq chosen clock (delivered Sent)

verifying :: Then -> Model
verifying chosen = (codeScreen chosen `on` SetSignupCode "123456") `on` SubmitSignupCode

verified :: Then -> SignupCodeOutcome -> Model
verified chosen outcome =
  let
    model = verifying chosen
  in
    model `on` SignupCodeReturned model.signupForm.seq outcome

-- | C-62 (登録の後の OAuth の戻り先)
naming :: Model
naming =
  UpdateSpec.base
    { route = Just SignupPasskey
    , page = pageForMaybeRoute (Just SignupPasskey)
    , session = Just { username: "turtton" }
    }
    `on` PasskeyNameOpened "Linux"

adding :: Model
adding = naming `on` AddPasskey

added :: PasskeyAddOutcome -> Model
added outcome = adding `on` PasskeyAddReturned adding.passkeyForm.seq outcome

loginEntry :: Model
loginEntry = UpdateSpec.base
  { route = Just Login
  , page = pageForMaybeRoute (Just Login)
  , session = Nothing
  }

passkeySending :: Model
passkeySending = step loginEntry (SignIn UsePasskey)

passkeyReturned :: PasskeyOutcome -> Model
passkeyReturned outcome = step passkeySending (SignIn (PasskeyReturned passkeySending.loginForm.seq outcome))

shows :: String -> SignupScreen -> Maybe String -> Model -> Effect Unit
shows name screen banner model =
  check name { screen: show' screen, banner } { screen: show' model.signupForm.screen, banner: model.errorMessage }
  where
  show' = case _ of
    SignupEmail -> "C-60"
    SignupCode ThenPasskey -> "C-61"
    SignupCode ThenDone -> "C-66"

render :: Model -> Effect String
render model = FRS.render (view model)

contain :: String -> String -> String -> Effect Unit
contain name html text = check name true (contains (Pattern text) html)

absent :: String -> String -> String -> Effect Unit
absent name html text = check name false (contains (Pattern text) html)

run :: Effect Unit
run = do
  -- S1・S2
  check "submitting the address sends one request" 1 (effects entry (SignUp (SubmitSignupEmail ThenPasskey)))
  check "a second submit while sending does nothing" 0 (effects (sending ThenPasskey) (SignUp (SubmitSignupEmail ThenDone)))
  shows "S1 passkey -> C-61" (SignupCode ThenPasskey) Nothing (codeScreen ThenPasskey)
  shows "S1 mail -> C-66" (SignupCode ThenDone) Nothing (codeScreen ThenDone)
  let
    waiting = sending ThenDone
    limited = waiting `on` SignupSendReturned waiting.signupForm.seq ThenDone clock (delivered (LimitedUntil "1970-01-01T00:20:00Z"))
    failed = waiting `on` SignupSendReturned waiting.signupForm.seq ThenDone clock SignupSendFailed
  shows "S1 limited -> C-66" (SignupCode ThenDone) Nothing limited
  check "S1 limited shows 制限中" "再送 制限中" (resendLabel limited.signupForm.resend)
  shows "S2 failure stays on C-60" SignupEmail retry failed
  check "S2 keeps the address" "turtton@mail.example" failed.signupForm.email

  for_ [ ThenPasskey, ThenDone ] \chosen -> do
    let
      name = case chosen of
        ThenPasskey -> "C-61 "
        ThenDone -> "C-66 "
      timer = (codeScreen chosen).signupForm.resend.timer
      over = codeScreen chosen `on` SignupTick timer (clock.now + 60000.0)
      resending = (over `on` SetSignupCode "12") `on` SignupSendAgain
      answer outcome = resending `on` SignupSendReturned resending.signupForm.seq chosen clock outcome
    -- S3〜S5
    check (name <> "resend is not sent during the countdown") 0 (effects (codeScreen chosen) (SignUp SignupSendAgain))
    check (name <> "resend sends one request") 1 (effects over (SignUp SignupSendAgain))
    shows (name <> "S3 stays") (SignupCode chosen) Nothing (answer (delivered Sent))
    check (name <> "S3 keeps the input") "12" (answer (delivered Sent)).signupForm.code
    shows (name <> "S4 restart -> C-60") SignupEmail retry (answer SignupRestart)
    shows (name <> "S5 failure stays") (SignupCode chosen) retry (answer SignupSendFailed)
    -- V1・V2・V4
    shows (name <> "V1 wrong code stays without a banner") (SignupCode chosen) Nothing (verified chosen SignupWrongCode)
    check (name <> "V1 marks the code as wrong") true (verified chosen SignupWrongCode).signupForm.invalid
    shows (name <> "V2 failure stays") (SignupCode chosen) retry (verified chosen SignupCodeFailed)
    check (name <> "V2 keeps the input") "123456" (verified chosen SignupCodeFailed).signupForm.code
    let model = verifying chosen
    check (name <> "V4 leaves for OAuth") 1 (effects model (SignUp (SignupCodeReturned model.signupForm.seq (SignupAccepted chosen))))

  -- P1〜P4 (ログイン)
  check "P1 the passkey login is one request" 1 (effects loginEntry (SignIn UsePasskey))
  check "a second press while asking does nothing" 0 (effects passkeySending (SignIn UsePasskey))
  check "P2 failure stays on C-50 with a banner" retry (passkeyReturned PasskeyFailed).errorMessage
  check "P3 a cancelled dialog stays without a banner" Nothing (passkeyReturned PasskeyCancelled).errorMessage
  check "P3 the screen can be used again" false (passkeyReturned PasskeyCancelled).savePending
  check "P4 leaves for OAuth" 1 (effects passkeySending (SignIn (PasskeyReturned passkeySending.loginForm.seq PasskeyAccepted)))

  -- P1〜P4 (登録の passkey)
  check "the device name is the first value of the name" "Linux" naming.passkeyForm.name
  check "a typed name is not overwritten" "YubiKey" ((naming `on` SetPasskeyName "YubiKey") `on` PasskeyNameOpened "Linux").passkeyForm.name
  check "P1 adding is one request" 1 (effects naming (SignUp AddPasskey))
  check "a second press while adding does nothing" 0 (effects adding (SignUp AddPasskey))
  check "an empty name is not sent" 0 (effects (naming `on` SetPasskeyName "  ") (SignUp AddPasskey))
  check "P2 failure stays on C-62 with a banner" { banner: retry, added: Nothing }
    { banner: (added PasskeyAddFailed).errorMessage, added: (added PasskeyAddFailed).passkeyForm.added }
  check "P3 a cancelled dialog stays on C-62 without a banner" { banner: Nothing, added: Nothing, pending: false }
    { banner: (added PasskeyAddCancelled).errorMessage, added: (added PasskeyAddCancelled).passkeyForm.added, pending: (added PasskeyAddCancelled).savePending }
  check "P4 shows C-64" (Just "Linux") (added (PasskeyAdded "Linux")).passkeyForm.added
  check "an answer after leaving the screen is ignored" Nothing
    ((adding { route = Just SignupDone }) `on` PasskeyAddReturned adding.passkeyForm.seq (PasskeyAdded "Linux")).passkeyForm.added

  -- ルート
  check "opening the name screen asks for the device name" 1
    (effects (UpdateSpec.base { isHydrated = false, route = Just SignupPasskey }) (UrlChanged (Just SignupPasskey)))
  check "a signed-in visitor of /signup goes home" true
    ((step (UpdateSpec.base { route = Just Signup, session = Just { username: "turtton" } }) (UrlChanged (Just Signup))).route == Just Home)
  check "a signed-out visitor of /signup stays" true ((step entry (UrlChanged (Just Signup))).route == Just Signup)
  check "a signed-out visitor of /signup/done goes to login" true ((step entry (UrlChanged (Just SignupDone))).route == Just Login)

  -- 画面の中身
  loginHtml <- render loginEntry
  contain "C-50 offers a passkey" loginHtml "passkey でログイン"
  contain "C-50 links to sign up" loginHtml "href=\"/signup\""
  entryHtml <- render entry
  contain "C-60 creates with a passkey" entryHtml "passkey で作る"
  contain "C-60 creates with mail" entryHtml "メールで作る"
  absent "C-60 says メール on the button" entryHtml "メールのコードで作る"
  contain "C-60 notes that both confirm the address" entryHtml "どちらもメールを確認します"
  passkeyCodeHtml <- render (codeScreen ThenPasskey)
  contain "C-61 shows step 1 of 3" passkeyCodeHtml "手順 1/3"
  contain "C-61 goes on" passkeyCodeHtml "次へ"
  contain "C-61 labels the masked address" passkeyCodeHtml "t•••@mail.example に届いた 6 桁"
  mailCodeHtml <- render (codeScreen ThenDone)
  absent "C-66 has no step dots" mailCodeHtml "手順"
  contain "C-66 creates" mailCodeHtml ">作る<"
  nameHtml <- render naming
  contain "C-62 shows step 2 of 3" nameHtml "手順 2/3"
  contain "C-62 explains the name" nameHtml "この端末の名前 · 変えられます"
  contain "C-62 starts" nameHtml "登録を始める"
  contain "C-62 goes back to C-65" nameHtml "href=\"/signup/done\""
  addedHtml <- FRS.render (PasskeyName.view (added (PasskeyAdded "Pixel 8")).passkeyForm Nothing false)
  contain "C-64 shows the passkey name" addedHtml "Pixel 8"
  absent "C-64 offers no second add" addedHtml "href=\"/signup/passkey\""
  doneHtml <- FRS.render Signup.donePage
  contain "C-65 has no passkey yet" doneHtml "なし"
  contain "C-65 adds one" doneHtml "href=\"/signup/passkey\""
  contain "C-65 uses the term 2 段階認証" doneHtml "2 段階認証"

  -- C-55: 残り 3 個以下のときだけ帯を出す
  lowHtml <- FRS.render (Accounts.recoveryBanner (Just 3))
  contain "C-55 warns at 3" lowHtml "リカバリーコード残り 3"
  contain "C-55 offers to reissue" lowHtml "再発行"
  enoughHtml <- FRS.render (Accounts.recoveryBanner (Just 4))
  absent "C-55 says nothing at 4" enoughHtml "リカバリーコード残り"
  noneHtml <- FRS.render (Accounts.recoveryBanner Nothing)
  absent "C-55 says nothing without codes" noneHtml "リカバリーコード残り"
  homeHtml <- render (UpdateSpec.base { route = Just Home, page = pageForMaybeRoute (Just Home), recoveryCodesLeft = Just 2 })
  contain "C-55 is on the home screen" homeHtml "リカバリーコード残り 2"
