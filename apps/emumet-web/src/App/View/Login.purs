-- | ログインの画面 (C-50・C-51・C-53・C-54)。状態と遷移は App.Login.Types と Client.Login。
module App.View.Login where

import Prelude

import App.Login.Types (LoginForm, LoginMsg(..), Screen(..), SecondMethod(..), canResend, maskEmail, resendLabel)
import App.Message (Message(..))
import App.Route (Route(..))
import App.View.Link (plainLink)
import App.View.Links (Icon(..), icon)
import ShuttlePub.UI.Theme as T
import Data.Array (range)
import Data.Maybe (Maybe(..), maybe)
import Data.String.Common (trim)
import Flame (Html)
import Flame.Html.Attribute as HA
import Flame.Html.Element as HE
import Flame.Types (NodeData)

-- | エラー帯の文言はこの 2 つだけ
retryText :: String
retryText = "もう一度お試しください"

unavailableText :: String
unavailableText = "一時的に利用できません。しばらくしてからやり直してください"

view :: LoginForm -> Maybe String -> Boolean -> Html Message
view form errorMsg pending =
  HE.div [ HA.class' "space-y-4 max-w-sm mx-auto pt-12" ]
    [ errorBanner errorMsg
    , case form.screen of
        EmailScreen -> emailScreen form pending
        CodeScreen -> codeScreen form pending
        SecondScreen method -> secondScreen method form pending
    ]

errorBanner :: Maybe String -> Html Message
errorBanner = case _ of
  Nothing -> HE.div [ HA.class' "hidden" ] []
  Just msg ->
    HE.div [ HA.class' ("px-4 py-3 text-sm " <> T.roundedTheme <> " " <> T.textError <> " border " <> T.borderTheme <> " bg-red-500/10"), HA.createAttribute "role" "alert" ]
      [ HE.text msg ]

signIn :: LoginMsg -> Message
signIn = SignIn

emailScreen :: LoginForm -> Boolean -> Html Message
emailScreen form pending =
  card (signIn SubmitEmail)
    [ head [ title "ログイン" ]
    , HE.button
        [ HA.class' (primaryClass <> " w-full inline-flex items-center justify-center gap-1.5"), HA.type' "button", HA.disabled pending, HA.onClick (signIn UsePasskey) ]
        [ icon "w-4 h-4" IFingerprint, HE.text "passkey でログイン" ]
    , HE.div [ HA.class' ("text-center text-xs " <> T.textMuted) ] [ HE.text "または" ]
    , field "login-email" (Just IMail) "メール"
        [ HA.type' "email", HA.value form.email, HA.disabled pending, HA.onInput (signIn <<< SetEmail), HA.createAttribute "autocomplete" "username", HA.placeholder "user@example.com" ]
        ""
    , HE.button
        [ HA.class' (outlineClass <> " w-full"), HA.type' "submit", HA.disabled (trim form.email == "" || pending) ]
        [ HE.text "コードを送る" ]
    , HE.div [ HA.class' "flex justify-end" ] [ plainLink linkClass Signup [ HE.text "アカウントを作る" ] ]
    ]

codeScreen :: LoginForm -> Boolean -> Html Message
codeScreen form pending =
  card (signIn SubmitCode)
    [ head
        [ HE.button
            [ HA.type' "button", HA.class' ("p-1 -ml-1 " <> T.textMuted <> " " <> T.hoverTextAccent), HA.createAttribute "aria-label" "戻る", HA.onClick (signIn BackToEmail) ]
            [ icon "w-4 h-4" IBack ]
        , title "メールのコード"
        ]
    , maybe hidden senderLine form.from
    , HE.p [ HA.class' ("flex items-start gap-1.5 text-xs " <> T.textSecondary) ]
        [ icon "w-3.5 h-3.5 mt-0.5" IInfo
        , HE.span_ [ HE.text ("このコードは Emumet (" <> form.host <> ") の画面にだけ入力してください") ]
        ]
    , codeField (maskEmail form.email <> " に届いた 6 桁") form
    , maybe hidden limitNote form.resend.limitedAt
    , HE.div [ HA.class' "flex items-center justify-between" ]
        [ textButton (pending || not (canResend form.resend)) (signIn SendAgain) (map (const IClock) form.resend.limitedAt) (resendLabel form.resend)
        , textButton false (signIn BackToEmail) Nothing "別のメール"
        ]
    , submitButton form pending
    ]

-- | 認証メールの差出人 (設定があるときだけ)
senderLine :: String -> Html Message
senderLine from =
  HE.p [ HA.class' ("flex items-center gap-1.5 text-sm " <> T.textSecondary) ]
    [ icon "w-3.5 h-3.5" IMail
    , HE.span_ [ HE.span [ HA.class' "font-mono break-all" ] [ HE.text from ], HE.text " から" ]
    ]

limitNote :: String -> Html Message
limitNote at = alertNote IClock ("送信の上限に達しました · " <> at <> " 以降にもう一度お試しください")

secondScreen :: SecondMethod -> LoginForm -> Boolean -> Html Message
secondScreen method form pending =
  card (signIn SubmitSecond)
    ( [ head [ title "2 段階認証", dots 2 2 ] ]
        <> body
        <> [ submitButton form pending ]
    )
  where
  info = form.secondStep
  body = case method of
    Totp ->
      [ codeField "認証アプリの 6 桁" form
      , if info.recovery then textButton false (signIn (ShowSecondMethod RecoveryCode)) (Just IList) "リカバリーコードを使う" else hidden
      ]
    RecoveryCode ->
      [ field "login-recovery" (Just IList) "リカバリーコード"
          [ HA.type' "text", HA.value form.code, HA.onInput (signIn <<< SetCode), HA.createAttribute "autocomplete" "off", HA.createAttribute "autocapitalize" "off", HA.createAttribute "spellcheck" "false" ]
          "font-mono"
      , invalidNote form.invalid
      , maybe hidden remaining info.recoveryLeft
      , if info.totp then textButton false (signIn (ShowSecondMethod Totp)) (Just IPhone) "認証アプリのコードを使う" else hidden
      ]
  remaining left =
    HE.div [ HA.class' "space-y-2" ]
      [ HE.p [ HA.class' ("text-xs " <> T.textMuted) ] [ HE.text ("使ったコードは無効になります · 残り " <> show left) ]
      , if left <= 3 then alertNote IAlert ("残り " <> show left <> " · ログイン後に再発行をおすすめします") else hidden
      ]

codeField :: String -> LoginForm -> Html Message
codeField label form =
  HE.div [ HA.class' "space-y-1.5" ]
    [ field "login-code" Nothing label
        [ HA.type' "text", HA.value form.code, HA.onInput (signIn <<< SetCode), HA.createAttribute "inputmode" "numeric", HA.createAttribute "autocomplete" "one-time-code" ]
        "font-mono tracking-widest"
    , invalidNote form.invalid
    ]

invalidNote :: Boolean -> Html Message
invalidNote false = hidden
invalidNote true =
  HE.p [ HA.class' ("text-sm " <> T.textError), HA.createAttribute "role" "alert" ]
    [ HE.text "コードが正しくないか、期限が切れています" ]

card :: Message -> Array (Html Message) -> Html Message
card onSubmit = HE.form [ HA.class' (T.surface <> " p-6 space-y-4"), HA.onSubmit onSubmit ]

head :: Array (Html Message) -> Html Message
head = HE.div [ HA.class' "flex items-center gap-2" ]

title :: String -> Html Message
title text = HE.h1 [ HA.class' ("flex-1 text-xl font-bold tracking-tight " <> T.textHeading) ] [ HE.text text ]

-- | 手順の点 (C-53・C-54)
dots :: Int -> Int -> Html Message
dots current total =
  HE.span
    [ HA.class' "inline-flex gap-1", HA.createAttribute "role" "img", HA.createAttribute "aria-label" ("手順 " <> show current <> "/" <> show total) ]
    (map dot (range 1 total))
  where
  dot i = HE.span [ HA.class' ("w-1.5 h-1.5 rounded-full " <> if i == current then T.bgAccent else "bg-border") ] []

field :: String -> Maybe Icon -> String -> Array (NodeData Message) -> String -> Html Message
field id mark label attributes extra =
  HE.div [ HA.class' "space-y-1.5" ]
    [ HE.label [ HA.class' ("flex items-center gap-1.5 text-sm font-medium " <> T.textPrimary), HA.createAttribute "for" id ]
        [ maybe (HE.span [ HA.class' "hidden" ] []) (icon "w-3.5 h-3.5") mark, HE.text label ]
    , HE.input ([ HA.id id, HA.class' (inputClass <> " w-full " <> extra) ] <> attributes)
    ]

submitButton :: LoginForm -> Boolean -> Html Message
submitButton form pending =
  HE.button
    [ HA.class' ("w-full px-4 py-2.5 text-sm font-medium text-white " <> T.bgAccent <> " " <> T.hoverBgAccent <> " " <> T.roundedTheme <> " transition-colors disabled:opacity-50 disabled:cursor-not-allowed")
    , HA.type' "submit"
    , HA.disabled (trim form.code == "" || pending)
    ]
    [ HE.text "ログイン" ]

textButton :: Boolean -> Message -> Maybe Icon -> String -> Html Message
textButton disabled onClick mark label =
  HE.button
    [ HA.type' "button"
    , HA.class' ("inline-flex items-center gap-1 text-sm " <> T.textAccent <> " hover:underline disabled:no-underline disabled:opacity-60 disabled:cursor-not-allowed")
    , HA.disabled disabled
    , HA.onClick onClick
    ]
    [ maybe (HE.span [ HA.class' "hidden" ] []) (icon "w-3.5 h-3.5") mark, HE.text label ]

alertNote :: Icon -> String -> Html Message
alertNote mark text =
  HE.div [ HA.class' ("flex items-start gap-2 px-3 py-2 text-sm border " <> T.borderTheme <> " " <> T.roundedTheme <> " " <> T.textWarning), HA.createAttribute "role" "alert" ]
    [ icon "w-4 h-4 mt-0.5" mark, HE.span_ [ HE.text text ] ]

hidden :: Html Message
hidden = HE.div [ HA.class' "hidden" ] []

outlineClass :: String
outlineClass = "px-4 py-2.5 text-sm font-medium " <> T.textPrimary <> " border " <> T.borderTheme <> " " <> T.roundedTheme <> " hover:bg-bg-surface transition-colors disabled:opacity-50 disabled:cursor-not-allowed"

inputClass :: String
inputClass = "px-3 py-2 text-sm border " <> T.borderTheme <> " " <> T.bgSurface <> " " <> T.textPrimary <> " " <> T.roundedTheme <> " focus:outline-none focus:ring-2 focus:ring-accent/50"

primaryClass :: String
primaryClass = "px-4 py-2.5 text-sm font-medium text-white " <> T.bgAccent <> " " <> T.hoverBgAccent <> " " <> T.roundedTheme <> " transition-colors disabled:opacity-50 disabled:cursor-not-allowed"

linkClass :: String
linkClass = "text-sm " <> T.textAccent <> " hover:underline"
