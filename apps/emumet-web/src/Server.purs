module Server where

import Prelude

import App.Fixtures (fixtures)
import App.Admin.Types (Gate, Loadable(..), emptyAdminModel) as AdminTypes
import Data.Argonaut.Decode (decodeJson)
import Data.Argonaut.Parser (jsonParser)
import App.Links.Types (emptyLinksModel)
import App.Login.Types (emptyLoginForm)
import App.Signup.Types (emptyPasskeyForm, emptySignupForm)
import App.Message (Message)
import App.Model (Model, RemoteData(..), emptyNewAccountForm, pageForMaybeRoute)
import App.Route (isAdminRoute, routeCodec)
import App.View (view)
import ShuttlePub.UI.Layout as UI.Layout
import Data.Array (find)
import Data.Either (hush)
import Data.Maybe (Maybe(..), maybe)
import Effect (Effect)
import Effect.Exception (throw)
import Flame.Application.Internal.PreMount (injectState, tagSerializedState, idSerializedState, attributeSerializedState, onlyLetters)
import Flame.Html.Attribute as HA
import Flame.Html.Element as HE
import Flame.Renderer.String as FRS
import Flame.Serialization as FS
import Flame.Types (Html)
import Routing.Duplex (parse)

selector :: String
selector = "main#app"

-- | 管理画面の範囲 (/admin) の SSR で index.ts (bff/admin-ssr.ts) が渡す初期状態。空文字・decode できない値は「無し」。
-- | username は未ログインなら null (session を作らない)
type AdminSsrState =
  { username :: Maybe String
  , isAdmin :: Boolean
  , forbidden :: Boolean
  , gate :: Maybe AdminTypes.Gate
  }

decodeAdminSsrState :: String -> Maybe AdminSsrState
decodeAdminSsrState raw = hush (jsonParser raw) >>= (hush <<< decodeJson)

renderPage :: String -> String -> Effect String
renderPage urlPath adminState = do
  let
    mRoute = hush $ parse routeCodec urlPath
    page = pageForMaybeRoute mRoute
    ssr = decodeAdminSsrState adminState
    -- 強制開放中の警告帯を SSR 直後から出すため、認可済みの呼び出し者と登録ゲートの状態で描画し、そのまま hydration する
    admin = case ssr of
      Just state -> AdminTypes.emptyAdminModel { isAdmin = Just state.isAdmin, forbidden = state.forbidden, gate = maybe AdminTypes.NotLoaded AdminTypes.Loaded state.gate }
      Nothing -> AdminTypes.emptyAdminModel
    session = ssr >>= \state -> map (\username -> { username }) state.username
    model = { route: mRoute, page, isHydrated: false, session, sessionVerified: false, loginForm: emptyLoginForm, signupForm: emptySignupForm, passkeyForm: emptyPasskeyForm, recoveryCodesLeft: Nothing, accounts: NotAsked, selectedAccount: NotAsked, newAccountForm: emptyNewAccountForm, editProfileForm: Nothing, editMetadataForm: Nothing, setUsernameDialog: Nothing, instanceHost: NotAsked, errorMessage: Nothing, savePending: false, saveGeneration: 0, admin, links: emptyLinksModel }
  renderModel model

-- | 実在する管理画面の path か (クエリを含む。renderPage と同じ routeCodec の解釈。bff/admin-ssr.ts が gate の取得と 200 の判断に使う)
isAdminPagePath :: String -> Boolean
isAdminPagePath path = maybe false isAdminRoute (hush (parse routeCodec path))

-- | Route になる path か (Route にならなければ renderPage は NotFound を描く。bff/admin-ssr.ts が HTTP の状態 (200・404) に使う)
isKnownPath :: String -> Boolean
isKnownPath path = case hush (parse routeCodec path) of
  Just _ -> true
  Nothing -> false

-- | The SSR page (HTML + serialized state) for any state of the app.
renderModel :: Model -> Effect String
renderModel model = do
  let
    appView = view model
    stateEl = mkStateElement model
    withState = injectState stateEl appView
    fullDoc = UI.Layout.document "Emumet" withState
  FRS.render fullDoc

-- | The states the hydration check serves (see App.Fixtures): id and the URL each belongs to.
fixtureList :: Array { id :: String, path :: String }
fixtureList = map (\f -> { id: f.id, path: f.path }) fixtures

renderFixture :: String -> Effect String
renderFixture id = case find (\f -> f.id == id) fixtures of
  Just f -> renderModel f.model
  Nothing -> throw ("unknown fixture: " <> id)

mkStateElement :: Model -> Html Message
mkStateElement model =
  HE.createElement tagSerializedState
    [ HA.style { display: "none" }
    , HA.id $ idSerializedState sanitizedSelector
    , HA.createAttribute (attributeSerializedState sanitizedSelector) sanitizedSelector
    ]
    [ HE.text $ FS.serialize model ]
  where
  sanitizedSelector = onlyLetters selector
