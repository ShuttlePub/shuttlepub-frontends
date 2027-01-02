-- | 新規登録の画面 (C-60 メール・C-61 と C-66 コード) と完了 (C-65。C-64 も同じ形)。状態と遷移は App.Signup.Types と Client.Signup。
module App.View.Signup where

import Prelude

import App.Login.Types (canResend, maskEmail, resendLabel)
import App.Message (Message(..))
import App.Route (Route(..))
import App.Signup.Types (SignupForm, SignupMsg(..), SignupScreen(..), Then(..))
import App.View.Link (plainLink)
import App.View.Links (Icon(..), icon)
import App.View.Login (dots, errorBanner, field, head, hidden, invalidNote, limitNote, linkClass, outlineClass, primaryClass, senderLine, textButton, title)
import Data.Maybe (Maybe(..), maybe)
import Data.String.Common (trim)
import Flame (Html)
import Flame.Html.Attribute as HA
import Flame.Html.Element as HE
import ShuttlePub.UI.Theme as T

view :: SignupForm -> Maybe String -> Boolean -> Html Message
view form errorMsg pending =
  HE.div [ HA.class' "space-y-4 max-w-sm mx-auto pt-12" ]
    [ errorBanner errorMsg
    , case form.screen of
        SignupEmail -> emailScreen form pending
        SignupCode chosen -> codeScreen chosen form pending
    ]

signUp :: SignupMsg -> Message
signUp = SignUp

-- | C-60。Enter は「passkey で作る」になる
emailScreen :: SignupForm -> Boolean -> Html Message
emailScreen form pending =
  HE.form [ HA.class' (T.surface <> " p-6 space-y-4"), HA.onSubmit (signUp (SubmitSignupEmail ThenPasskey)) ]
    [ head [ title "アカウントを作る" ]
    , field "signup-email" (Just IMail) "メール"
        [ HA.type' "email", HA.value form.email, HA.disabled pending, HA.onInput (signUp <<< SetSignupEmail), HA.createAttribute "autocomplete" "email", HA.placeholder "user@example.com" ]
        ""
    , HE.div [ HA.class' "flex flex-col gap-2" ]
        [ HE.button
            [ HA.class' (primaryClass <> " w-full inline-flex items-center justify-center gap-1.5"), HA.type' "submit", HA.disabled disabled ]
            [ icon "w-4 h-4" IFingerprint, HE.text "passkey で作る" ]
        , HE.button
            [ HA.class' (outlineClass <> " w-full inline-flex items-center justify-center gap-1.5"), HA.type' "button", HA.disabled disabled, HA.onClick (signUp (SubmitSignupEmail ThenDone)) ]
            [ icon "w-4 h-4" IMail, HE.text "メールで作る" ]
        ]
    , HE.div [ HA.class' "flex items-center justify-between gap-2 flex-wrap" ]
        [ HE.span [ HA.class' ("text-xs " <> T.textMuted) ] [ HE.text "どちらもメールを確認します" ]
        , plainLink linkClass Login [ HE.text "ログイン" ]
        ]
    ]
  where
  disabled = trim form.email == "" || pending

codeScreen :: Then -> SignupForm -> Boolean -> Html Message
codeScreen chosen form pending =
  HE.form [ HA.class' (T.surface <> " p-6 space-y-4"), HA.onSubmit (signUp SubmitSignupCode) ]
    [ head
        [ HE.button
            [ HA.type' "button", HA.class' ("p-1 -ml-1 " <> T.textMuted <> " " <> T.hoverTextAccent), HA.createAttribute "aria-label" "戻る", HA.onClick (signUp BackToSignupEmail) ]
            [ icon "w-4 h-4" IBack ]
        , title "メールの確認"
        , if chosen == ThenPasskey then dots 1 3 else hidden
        ]
    , maybe hidden senderLine form.from
    , HE.div [ HA.class' "space-y-1.5" ]
        [ field "signup-code" Nothing (maskEmail form.email <> " に届いた 6 桁")
            [ HA.type' "text", HA.value form.code, HA.onInput (signUp <<< SetSignupCode), HA.createAttribute "inputmode" "numeric", HA.createAttribute "autocomplete" "one-time-code" ]
            "font-mono tracking-widest"
        , invalidNote form.invalid
        ]
    , maybe hidden limitNote form.resend.limitedAt
    , HE.div [ HA.class' "flex items-center justify-between" ]
        [ textButton (pending || not (canResend form.resend)) (signUp SignupSendAgain) (map (const IClock) form.resend.limitedAt) (resendLabel form.resend)
        , textButton false (signUp BackToSignupEmail) Nothing "別のメール"
        ]
    , HE.button
        [ HA.class' (primaryClass <> " w-full inline-flex items-center justify-center gap-1.5"), HA.type' "submit", HA.disabled (trim form.code == "" || pending) ]
        case chosen of
          ThenPasskey -> [ HE.text "次へ", icon "w-4 h-4" IArrow ]
          ThenDone -> [ HE.text "作る" ]
    ]

-- | 完了。passkey の名前があれば C-64、なければ C-65 (「追加」で名前の画面へ)
done :: Maybe String -> Html Message
done passkey =
  HE.div [ HA.class' (T.surface <> " p-6 space-y-4") ]
    [ HE.div [ HA.class' "flex flex-col items-center gap-2" ]
        [ HE.span [ HA.class' ("inline-flex h-12 w-12 items-center justify-center rounded-full border " <> T.borderTheme <> " " <> T.textAccent) ] [ icon "w-6 h-6" ICheck ]
        , HE.h1 [ HA.class' ("text-xl font-bold tracking-tight " <> T.textHeading) ] [ HE.text "アカウントができました" ]
        ]
    , HE.dl [ HA.class' "grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm" ]
        [ term IMail "メール"
        , value
            [ HE.span [ HA.class' ("inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full border " <> T.borderTheme <> " " <> T.textAccent) ]
                [ icon "w-3 h-3" ICheck, HE.text "確認済み" ]
            ]
        , term IFingerprint "passkey"
        , value case passkey of
            Just name -> [ HE.span [ HA.class' "break-all" ] [ HE.text name ] ]
            Nothing ->
              [ HE.span [ HA.class' T.textMuted ] [ HE.text "なし" ]
              , plainLink ("inline-flex items-center gap-1 px-2 py-1 text-xs border " <> T.borderTheme <> " " <> T.roundedTheme <> " " <> T.textPrimary <> " hover:bg-bg-surface") SignupPasskey
                  [ icon "w-3.5 h-3.5" IPlus, HE.text "追加" ]
              ]
        , term IPhone "2 段階認証"
        , value [ HE.span [ HA.class' T.textMuted ] [ HE.text "あとで設定できます" ] ]
        ]
    , plainLink (primaryClass <> " block w-full text-center") Home [ HE.text "はじめる" ]
    ]
  where
  term mark label = HE.dt [ HA.class' ("flex items-center gap-1.5 " <> T.textMuted) ] [ icon "w-3.5 h-3.5" mark, HE.text label ]
  value = HE.dd [ HA.class' ("flex items-center gap-2 " <> T.textPrimary) ]

-- | /signup/done (C-65)
donePage :: Html Message
donePage = HE.div [ HA.class' "space-y-4 max-w-sm mx-auto pt-12" ] [ done Nothing ]
