module Test.UpdateSpec where

import App.Admin.Types (AdminMsg(ViewerLoaded), emptyAdminModel)
import Prelude

import App.Api.GraphQL.Types (AccountResponse(..))
import App.Links.Types (emptyLinksModel)
import App.Login.Types (emptyLoginForm)
import App.Signup.Types (emptyPasskeyForm, emptySignupForm)
import App.Message (Message(..), UsernameTarget(..))
import App.Model (DialogStep(..), Model, RemoteData(..), emptyNewAccountForm, emptySetUsernameDialog, pageForMaybeRoute)
import App.Route (Route(..))
import App.Username (Reason(..), Verdict(..))
import App.View (view)
import Client.Update (mkUpdate)
import Data.Array (length)
import Data.Maybe (Maybe(..))
import Data.Foldable (for_)
import Data.String (Pattern(..), contains)
import Data.Tuple (Tuple(..), fst, snd)
import Effect (Effect)
import Flame.Renderer.String as FRS
import Test.Util (check)
import Unsafe.Coerce (unsafeCoerce)

-- | The state transitions behind the username dialogs. `mkUpdate` needs a PushStateInterface only for
-- | navigation; none of the messages below navigate, so a placeholder is enough.
step :: Model -> Message -> Model
step model message = fst (mkUpdate (unsafeCoerce unit) model message)

-- | The number of effects the update asks for (fetches, redirects).
effectCount :: Model -> Message -> Int
effectCount model message = length (snd (mkUpdate (unsafeCoerce unit) model message))

account :: String -> AccountResponse
account id = AccountResponse
  { createdAt: "2026-01-01T00:00:00Z"
  , displayName: Nothing
  , id
  , isBot: false
  , moderation: Nothing
  , name: id
  , profileId: Just ("prof_" <> id)
  , profileUsername: Nothing
  , publicKey: Nothing
  }

base :: Model
base =
  { route: Just AccountNew
  , page: unsafeCoerce unit
  , isHydrated: true
  , session: Just { username: "u" }
  , sessionVerified: false
  , loginForm: emptyLoginForm
  , signupForm: emptySignupForm
  , passkeyForm: emptyPasskeyForm
  , recoveryCodesLeft: Nothing
  , accounts: Loaded []
  , selectedAccount: NotAsked
  , newAccountForm: emptyNewAccountForm
  , editProfileForm: Nothing
  , editMetadataForm: Nothing
  , setUsernameDialog: Nothing
  , instanceHost: Loaded "emumet.example"
  , errorMessage: Nothing
  , savePending: false
  , saveGeneration: 0
  , links: emptyLinksModel
  , admin: emptyAdminModel
  }

-- | The create modal with a name and an available username, `submitting` when Create was confirmed.
creating :: Int -> Boolean -> Model
creating gen submitting = base
  { newAccountForm = emptyNewAccountForm { name = "N", username = { value: "alice", verdict: Verified }, step = StepConfirm }
  , savePending = submitting
  , saveGeneration = gen
  }

-- | The set dialog on account `id` (loaded), with an available username.
setting :: String -> Int -> Boolean -> Model
setting id gen submitting = base
  { route = Just (AccountDetail id)
  , selectedAccount = Loaded { account: account id, profile: Nothing, metadata: [] }
  , setUsernameDialog = Just (emptySetUsernameDialog { username = { value: "bob", verdict: Verified }, step = StepConfirm })
  , savePending = submitting
  , saveGeneration = gen
  }

verdictOfNew :: Model -> Verdict
verdictOfNew m = m.newAccountForm.username.verdict

verdictOfSet :: Model -> Maybe Verdict
verdictOfSet m = map (_.username.verdict) m.setUsernameDialog

run :: Effect Unit
run = do
  let typedNewForCheck = base { newAccountForm = emptyNewAccountForm { name = "N", username = { value: "alice", verdict: Unverified } } }
  -- a late rejection must not change another operation's state
  let rejected = UsernameRejected ForNewAccount
  let inFlight = creating 5 true
  check "rejection of the current create applies: verdict, back to input, not pending" true
    (let m = step inFlight (rejected 5 Nothing "alice" Taken) in verdictOfNew m == Taken && m.newAccountForm.step == StepInput && not m.savePending)
  check "stale generation is ignored (a newer create is still pending)" true
    (let m = step inFlight (rejected 4 Nothing "alice" Taken) in verdictOfNew m == Verified && m.savePending && m.newAccountForm.step == StepConfirm)
  check "a different typed value is ignored" true
    (let m = step inFlight (rejected 5 Nothing "alice2" Taken) in verdictOfNew m == Verified && m.savePending)
  check "after leaving the page a late rejection changes nothing" true
    (let m = step (inFlight { route = Just Home }) (rejected 5 Nothing "alice" Taken) in verdictOfNew m == Verified && m.savePending)
  check "a rejection addressed to an account is ignored by the create modal" true
    (let m = step inFlight (rejected 5 (Just "acc_1") "alice" Taken) in verdictOfNew m == Verified && m.savePending)
  check "late AccountCreated of an older generation is ignored" true
    (let m = step inFlight (AccountCreated 4 (account "acc_9")) in m.savePending && m.route == Just AccountNew)
  check "late AccountCreateFailed of an older generation is ignored" true
    (let m = step inFlight (AccountCreateFailed 4 "boom") in m.savePending && m.errorMessage == Nothing)
  check "the current AccountCreateFailed returns to the input step with the message" true
    (let m = step inFlight (AccountCreateFailed 5 "boom") in not m.savePending && m.errorMessage == Just "boom" && m.newAccountForm.step == StepInput)

  let setInFlight = setting "acc_1" 7 true
  check "rejection of the current set applies" true
    (let m = step setInFlight (UsernameRejected ForExistingProfile 7 (Just "acc_1") "bob" (Rejected ReasonReserved)) in verdictOfSet m == Just (Rejected ReasonReserved) && not m.savePending)
  check "a rejection for another account is ignored" true
    (let m = step setInFlight (UsernameRejected ForExistingProfile 7 (Just "acc_2") "bob" Taken) in verdictOfSet m == Just Verified && m.savePending)
  check "a rejection of an older generation is ignored" true
    (let m = step setInFlight (UsernameRejected ForExistingProfile 6 (Just "acc_1") "bob" Taken) in verdictOfSet m == Just Verified && m.savePending)
  check "late already-set of an older generation is ignored" true
    (let m = step setInFlight (UsernameAlreadySet 6 "acc_1" "x") in m.setUsernameDialog /= Nothing && m.savePending)
  check "switching the account (UrlChanged) closes the dialog and invalidates the pending generation" true
    (let m = step setInFlight (UrlChanged (Just (AccountDetail "acc_2"))) in m.setUsernameDialog == Nothing && not m.savePending && m.saveGeneration > 7)
  check "so a late rejection after switching accounts changes nothing" true
    (let switched = step setInFlight (UrlChanged (Just (AccountDetail "acc_2"))) in (step switched (UsernameRejected ForExistingProfile 7 (Just "acc_1") "bob" Taken)).setUsernameDialog == Nothing)

  -- a late validation answer must not touch a confirmation or a request in flight
  check "a late check answer is ignored under the create confirmation" true
    (let m = step (creating 1 false) (UsernameChecked ForNewAccount "alice" Taken) in verdictOfNew m == Verified)
  check "a late check answer is ignored while the create is in flight" true
    (let m = step inFlight (UsernameChecked ForNewAccount "alice" Taken) in verdictOfNew m == Verified)
  check "a late check answer is ignored under the set confirmation" true
    (let m = step (setting "acc_1" 1 false) (UsernameChecked ForExistingProfile "bob" Taken) in verdictOfSet m == Just Verified)
  check "a check answer for the typed value still applies on the input step" true
    (let m = step typedNewForCheck (UsernameChecked ForNewAccount "alice" Taken) in verdictOfNew m == Taken)
  check "a check answer for an older value is ignored on the input step" true
    (let m = step typedNewForCheck (UsernameChecked ForNewAccount "alic" Taken) in verdictOfNew m == Unverified)
  check "an unconfirmed answer (429 / connection trouble) is recorded and never makes the value available" true
    (let m = step typedNewForCheck (UsernameChecked ForNewAccount "alice" Unavailable) in verdictOfNew m == Unavailable)
  check "Recheck after an unconfirmed answer asks again (verdict back to unverified)" true
    (let m = step (typedNewForCheck { newAccountForm = emptyNewAccountForm { name = "N", username = { value: "alice", verdict: Unavailable } } }) (RecheckUsername ForNewAccount) in verdictOfNew m == Unverified)
  check "Recheck is ignored under a confirmation" true
    (let m = step (creating 1 false) (RecheckUsername ForNewAccount) in verdictOfNew m == Verified)
  check "Recheck is ignored for a value the local rules refuse" true
    (let m = step (typedNewForCheck { newAccountForm = emptyNewAccountForm { name = "N", username = { value: "Alice", verdict: Unavailable } } }) (RecheckUsername ForNewAccount) in verdictOfNew m == Unavailable)
  check "a late Verified does not undo a taken verdict for the same value" true
    (let m = step (typedNewForCheck { newAccountForm = emptyNewAccountForm { name = "N", username = { value: "alice", verdict: Taken } } }) (UsernameChecked ForNewAccount "alice" Verified) in verdictOfNew m == Taken)
  check "a late Verified does not undo a taken verdict in the set dialog" true
    (let m = step ((setting "acc_1" 1 false) { setUsernameDialog = Just (emptySetUsernameDialog { username = { value: "bob", verdict: Taken } }) }) (UsernameChecked ForExistingProfile "bob" Verified) in verdictOfSet m == Just Taken)

  -- back / cancel while a request is in flight are refused; back otherwise returns to the input
  check "Back is refused while the create is in flight" true
    ((step inFlight BackNewAccount).newAccountForm.step == StepConfirm)
  check "Back returns to the input step" true
    ((step (creating 1 false) BackNewAccount).newAccountForm.step == StepInput)
  check "Cancel is refused while the create is in flight" true
    ((step inFlight CloseNewAccount).savePending)
  check "Back is refused while the set is in flight" true
    ((step setInFlight BackSetUsername).setUsernameDialog == (setInFlight.setUsernameDialog))

  -- nothing is confirmed until the host is known (the confirmation shows the finished ID)
  let typedNew = base { newAccountForm = emptyNewAccountForm { name = "N", username = { value: "alice", verdict: Verified } } }
  check "Create goes to the confirmation when the host is known" true
    ((step typedNew ReviewNewAccount).newAccountForm.step == StepConfirm)
  for_ [ NotAsked, Loading, Failed ] \host ->
    check "Create does not reach the confirmation while the host is not loaded" true
      ((step (typedNew { instanceHost = host }) ReviewNewAccount).newAccountForm.step == StepInput)
  check "Submit is refused without a known host" true
    (not (step ((creating 1 false) { instanceHost = Failed }) SubmitNewAccount).savePending)
  let typedSet = (setting "acc_1" 1 false) { setUsernameDialog = Just (emptySetUsernameDialog { username = { value: "bob", verdict: Verified } }) }
  check "Set goes to the confirmation when the host is known" true
    ((step typedSet ReviewSetUsername).setUsernameDialog == Just (emptySetUsernameDialog { username = { value: "bob", verdict: Verified }, step = StepConfirm }))
  check "Set does not reach the confirmation without a known host" true
    (map (_.step) (step (typedSet { instanceHost = Failed }) ReviewSetUsername).setUsernameDialog == Just StepInput)
  check "Confirming a set is refused without a known host" true
    (not (step ((setting "acc_1" 1 false) { instanceHost = Loading }) ConfirmSetUsername).savePending)
  check "Retry marks the host as loading only after a failure" true
    ( case (step (base { instanceHost = Failed }) RetryInstanceHost).instanceHost of
        Loading -> true
        _ -> false
    )
  check "Retry does nothing when the host is already known" true
    ( case (step base RetryInstanceHost).instanceHost of
        Loaded "emumet.example" -> true
        _ -> false
    )
  check "A failed host fetch is recorded, a later success replaces it" true
    ( case (step (step base InstanceHostFailed) (InstanceHostLoaded "h.example")).instanceHost of
        Loaded "h.example" -> true
        _ -> false
    )

  adminRouteTests

-- | 管理画面の Route の失効と viewer の境界 (F0-9。SP-6〜8)。
adminRouteModel :: Boolean -> Model
adminRouteModel verified = base
  { route = Just AdminRegistration
  , page = pageForMaybeRoute (Just AdminRegistration)
  , session = Just { username: "admin" }
  , sessionVerified = verified
  , admin = emptyAdminModel { isAdmin = Just true }
  }

-- | 管理画面 (admin-page)・「管理」の導線・通知ベルのどれかが描かれているか。
adminSurfaceShown :: Model -> Effect Boolean
adminSurfaceShown model = do
  html <- FRS.render (view model)
  pure (contains (Pattern "data-testid=\"admin-page\"") html || contains (Pattern ">管理<") html || contains (Pattern "notification-bell") html)

-- | 管理画面そのもの (admin-page) が描かれているか。
adminPageShown :: Model -> Effect Boolean
adminPageShown model = do
  html <- FRS.render (view model)
  pure (contains (Pattern "data-testid=\"admin-page\"") html)

adminRouteTests :: Effect Unit
adminRouteTests = do
  let
    viewerSaysAdmin = Admin (ViewerLoaded true)
    forbiddenModel = (adminRouteModel true) { admin = emptyAdminModel { isAdmin = Just false, forbidden = true } }
    -- 適用された失効: 確認済み session の SessionExpired、SSR 由来の未確認 session の SessionFailed
    expired = step (adminRouteModel true) SessionExpired
    failedUnverified = step (adminRouteModel false) SessionFailed
    expiredForbidden = step forbiddenModel SessionExpired

  for_ [ Tuple "SessionExpired (confirmed session)" expired, Tuple "SessionFailed (session from SSR only)" failedUnverified, Tuple "SessionExpired after FORBIDDEN" expiredForbidden ] \(Tuple label m) -> do
    check ("SP-6 " <> label <> ": no session is left and the admin Route stays") true (m.session == Nothing && m.route == Just AdminRegistration)
    check ("SP-6 " <> label <> ": the admin hint is dropped (Just false, so the page is the 404)") (Just false) m.admin.isAdmin
    check ("SP-6 " <> label <> ": a late viewer=admin is not taken in") (Just false) (step m viewerSaysAdmin).admin.isAdmin
    check ("SP-6 " <> label <> ": and asks for nothing") 0 (effectCount m viewerSaysAdmin)
    shown <- adminSurfaceShown (step m viewerSaysAdmin)
    check ("SP-6 " <> label <> ": the admin page, the nav entry and the bell are not drawn") false shown

  -- 確認済み session への古い SessionFailed は無視され、model は変わらない (既存の動作)
  let staleFailed = step (adminRouteModel true) SessionFailed
  check "SP-6c a stale SessionFailed on a confirmed session is ignored" true
    (staleFailed.session == Just { username: "admin" } && staleFailed.admin.isAdmin == Just true && staleFailed.route == Just AdminRegistration && staleFailed.sessionVerified)

  -- 対照: 正規の SessionLoaded の後に viewer を取り直せば戻る
  for_ [ Tuple "after SessionExpired" expired, Tuple "after SessionFailed" failedUnverified, Tuple "after FORBIDDEN and expiry" expiredForbidden ] \(Tuple label m) -> do
    let reloaded = step m (SessionLoaded { username: "admin" })
    check ("SP-7 " <> label <> ": SessionLoaded restores the session") true (reloaded.session == Just { username: "admin" })
    check ("SP-7 " <> label <> ": SessionLoaded asks for the viewer (one effect)") 1 (effectCount m (SessionLoaded { username: "admin" }))
    let readmitted = step reloaded viewerSaysAdmin
    check ("SP-7 " <> label <> ": the viewer then takes the admin hint in") (Just true) readmitted.admin.isAdmin
    shown <- adminPageShown readmitted
    check ("SP-7 " <> label <> ": and the admin page is drawn again") true shown

  -- session のない admin の Route: 転送せず、何も取りに行かない
  let signedOut = (adminRouteModel true) { session = Nothing, sessionVerified = false, admin = emptyAdminModel { isAdmin = Just false } }
  for_ [ Tuple "SessionFailed" SessionFailed, Tuple "SessionExpired" SessionExpired, Tuple "UrlChanged" (UrlChanged (Just AdminRegistration)) ] \(Tuple label message) -> do
    check ("SP-8 " <> label <> " without a session keeps the admin Route (no redirect to /login)") true ((step signedOut message).route == Just AdminRegistration)
    check ("SP-8 " <> label <> " without a session asks for nothing") 0 (effectCount signedOut message)
  -- 回帰: 保護された Route (Home) は今までどおり Login へ送る
  let homeSignedOut = base { route = Just Home, session = Nothing, sessionVerified = false }
  check "SP-8 regression: SessionFailed on Home still goes to Login" true ((step homeSignedOut SessionFailed).route == Just Login)
  check "SP-8 regression: and replaces the URL (one effect)" 1 (effectCount homeSignedOut SessionFailed)

  -- SPA: Route にならない URL へ移ると NotFound (日本語の文言)
  unknownHtml <- FRS.render (view (step (adminRouteModel true) (UrlChanged Nothing)))
  check "SPA: moving to a URL that is not a Route draws the NotFound page" true
    (contains (Pattern ">404</h1>") unknownHtml && contains (Pattern "ページが見つかりません") unknownHtml && not (contains (Pattern "Page not found.") unknownHtml))
