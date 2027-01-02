module App.Model where

import Prelude

import App.Admin.Types (AdminModel)
import App.Api.GraphQL.Types (AccountResponse, MetadataResponse, ProfileResponse)
import App.Links.Types (LinksModel)
import App.Login.Types (LoginForm)
import App.Signup.Types (PasskeyForm, SignupForm)
import App.Route (Route)
import App.Route as Route
import App.Username (Verdict(..))
import Data.Argonaut.Decode (class DecodeJson)
import Data.Argonaut.Decode.Generic (genericDecodeJson)
import Data.Argonaut.Encode (class EncodeJson)
import Data.Argonaut.Encode.Generic (genericEncodeJson)
import Data.Generic.Rep (class Generic)
import Data.Maybe (Maybe, maybe)

data PageModel = Home | Login | Signup | SignupPasskey | SignupDone | Settings | AccountNew | AccountDetail | UsernameHelp | AdminRegistration | AdminWebhook | NotFound

derive instance Generic PageModel _
derive instance Eq PageModel

instance EncodeJson PageModel where
  encodeJson = genericEncodeJson

instance DecodeJson PageModel where
  decodeJson = genericDecodeJson

data RemoteData a = NotAsked | Loading | Failed | Loaded a

derive instance Generic (RemoteData a) _

instance EncodeJson a => EncodeJson (RemoteData a) where
  encodeJson = genericEncodeJson

instance DecodeJson a => DecodeJson (RemoteData a) where
  decodeJson = genericDecodeJson

type AccountWithDetails =
  { account :: AccountResponse
  , profile :: Maybe ProfileResponse
  , metadata :: Array MetadataResponse
  }

-- Session info from BFF (GET /auth/session)
type SessionInfo =
  { username :: String
  }

-- Which step of a username dialog is showing: typing, or the "cannot be changed" confirmation.
data DialogStep = StepInput | StepConfirm

derive instance Eq DialogStep

derive instance Generic DialogStep _

instance EncodeJson DialogStep where
  encodeJson = genericEncodeJson

instance DecodeJson DialogStep where
  decodeJson = genericDecodeJson

-- A username being typed. The verdict is the server-side judgement for exactly this value.
type UsernameField =
  { value :: String
  , verdict :: Verdict
  }

emptyUsernameField :: UsernameField
emptyUsernameField = { value: "", verdict: Unverified }

-- Form state for creating a new account (shown as a modal over the account list)
type NewAccountForm =
  { name :: String
  , isBot :: Boolean
  , username :: UsernameField
  , step :: DialogStep
  }

emptyNewAccountForm :: NewAccountForm
emptyNewAccountForm = { name: "", isBot: false, username: emptyUsernameField, step: StepInput }

-- One-time username setting for an existing profile without one (Nothing = dialog closed)
type SetUsernameDialog =
  { username :: UsernameField
  , step :: DialogStep
  }

emptySetUsernameDialog :: SetUsernameDialog
emptySetUsernameDialog = { username: emptyUsernameField, step: StepInput }

-- Form state for editing a profile (Nothing = not editing)
type EditProfileForm =
  { displayName :: String
  , summary :: String
  , iconUrl :: String
  , bannerUrl :: String
  }

-- Form state for adding/editing metadata (Nothing = not editing)
-- id: Nothing = creating new, Just nanoid = editing existing
type EditMetadataForm =
  { id :: Maybe String
  , label :: String
  , content :: String
  }

type Model =
  { route :: Maybe Route
  , page :: PageModel
  , isHydrated :: Boolean
  , session :: Maybe SessionInfo
  -- session がクライアントの GET /auth/session で確かめられたか。SSR (管理画面) が渡した session は未確認で、
  -- その直後の 401 (SessionFailed) は古い応答として捨てずに反映する
  , sessionVerified :: Boolean
  , loginForm :: LoginForm
  , signupForm :: SignupForm
  , passkeyForm :: PasskeyForm
  -- C-55 の帯に使うリカバリーコードの残り (Home を開くたびに取り直す。取れなければ Nothing で帯を出さない)
  , recoveryCodesLeft :: Maybe Int
  , accounts :: RemoteData (Array AccountResponse)
  , selectedAccount :: RemoteData AccountWithDetails
  , newAccountForm :: NewAccountForm
  , editProfileForm :: Maybe EditProfileForm
  , editMetadataForm :: Maybe EditMetadataForm
  , setUsernameDialog :: Maybe SetUsernameDialog
  -- The @host part of an acct (fetched once per session; a failure is retried on demand)
  , instanceHost :: RemoteData String
  , errorMessage :: Maybe String
  , savePending :: Boolean
  -- Monotonic counter incremented on each save-initiating action. Carried into
  -- in-flight save messages so handlers can ignore results from stale operations
  -- (e.g. user navigated away then back, or fired a second save).
  , saveGeneration :: Int
  -- 登録ゲート管理 (管理者のみ。nav のベル・管理画面・警告帯)
  , admin :: AdminModel
  -- Profile の連携の管理 (b1 一覧・b3 詳細・b5 解除の確認。URL は変えず、ページ内の状態で切り替える)
  , links :: LinksModel
  }

pageForRoute :: Route -> PageModel
pageForRoute = case _ of
  Route.Home -> Home
  Route.Login -> Login
  Route.Signup -> Signup
  Route.SignupPasskey -> SignupPasskey
  Route.SignupDone -> SignupDone
  Route.Settings -> Settings
  Route.AccountNew -> AccountNew
  Route.AccountDetail _ -> AccountDetail
  Route.UsernameHelp -> UsernameHelp
  Route.AdminRegistration -> AdminRegistration
  Route.AdminWebhook -> AdminWebhook

-- | Check if a route requires authentication.
-- | 管理画面の Route は含めない: 未ログインの人を /login へ送らず、管理者でなければ NotFound を出す (D125)
isProtectedRoute :: Route -> Boolean
isProtectedRoute = case _ of
  Route.Login -> false
  Route.Signup -> false
  Route.UsernameHelp -> false
  r | Route.isAdminRoute r -> false
  _ -> true

pageForMaybeRoute :: Maybe Route -> PageModel
pageForMaybeRoute = maybe NotFound pageForRoute
