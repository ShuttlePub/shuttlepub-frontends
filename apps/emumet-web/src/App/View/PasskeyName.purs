-- | 登録の passkey (C-62 名前・C-63 ブラウザの画面を出している間・C-64 できました)。
module App.View.PasskeyName where

import Prelude

import App.Message (Message(..))
import App.Route (Route(..))
import App.Signup.Types (PasskeyForm, SignupMsg(..))
import App.View.Link (plainLink)
import App.View.Links (Icon(..), icon)
import App.View.Login (dots, errorBanner, field, head, primaryClass, title)
import App.View.Signup (done)
import Data.Maybe (Maybe(..))
import Data.String.Common (trim)
import Flame (Html)
import Flame.Html.Attribute as HA
import Flame.Html.Element as HE
import ShuttlePub.UI.Theme as T

view :: PasskeyForm -> Maybe String -> Boolean -> Html Message
view form errorMsg pending =
  HE.div [ HA.class' "space-y-4 max-w-sm mx-auto pt-12" ]
    [ errorBanner errorMsg
    , case form.added of
        Nothing -> nameScreen form pending
        Just name -> done (Just name)
    ]

nameScreen :: PasskeyForm -> Boolean -> Html Message
nameScreen form pending =
  HE.form [ HA.class' (T.surface <> " p-6 space-y-4"), HA.onSubmit (SignUp AddPasskey) ]
    [ head
        [ plainLink ("p-1 -ml-1 " <> T.textMuted <> " " <> T.hoverTextAccent) SignupDone
            [ HE.span [ HA.createAttribute "role" "img", HA.createAttribute "aria-label" "戻る" ] [ icon "w-4 h-4" IBack ] ]
        , title "アカウントを作る"
        , dots 2 3
        ]
    , field "passkey-name" (Just IFingerprint) "名前"
        [ HA.type' "text", HA.value form.name, HA.disabled pending, HA.onInput (SignUp <<< SetPasskeyName), HA.createAttribute "maxlength" "64", HA.createAttribute "autocomplete" "off" ]
        ""
    , HE.p [ HA.class' ("flex items-center gap-1 text-xs " <> T.textMuted) ]
        [ icon "w-3.5 h-3.5" IPhone, HE.span_ [ HE.text "この端末の名前 · 変えられます" ] ]
    , HE.button
        [ HA.class' (primaryClass <> " w-full inline-flex items-center justify-center gap-1.5"), HA.type' "submit", HA.disabled (pending || trim form.name == "") ]
        [ icon "w-4 h-4" IFingerprint, HE.text "登録を始める" ]
    ]
