module App.View.AccountDetail where

import Prelude

import App.Api.GraphQL.Types (AccountResponse(..), MetadataResponse(..), ProfileResponse(..))
import App.Format (formatDate)
import App.Links.Types (LinksModel, Screen(..))
import App.View.Links as L
import App.Message (Message(..), UsernameTarget(..))
import App.Model (AccountWithDetails, DialogStep(..), EditMetadataForm, EditProfileForm, RemoteData(..), SetUsernameDialog)
import App.Username (isAvailable)
import App.View.UsernameUi as U
import ShuttlePub.UI.Theme as T
import Data.Array (null) as Array
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String.CodeUnits (take)
import Data.String.Common (toUpper, trim)
import Flame (Html)
import Flame.Html.Attribute as HA
import Flame.Html.Element as HE

view :: RemoteData AccountWithDetails -> Maybe EditProfileForm -> Maybe EditMetadataForm -> Maybe SetUsernameDialog -> RemoteData String -> Maybe String -> Boolean -> LinksModel -> Html Message
view detail editProfile editMetadata setDialog host errorMsg savePending links =
  case detail of
    NotAsked ->
      HE.text ""
    Loading ->
      HE.div [ HA.class' ("flex items-center justify-center py-16 " <> T.textMuted) ]
        [ HE.text "Loading account..." ]
    Failed ->
      HE.div [ HA.class' "space-y-4 py-8 px-4" ]
        [ HE.div [ HA.class' ("flex items-center justify-center py-8 " <> T.textError) ]
            [ HE.text "Failed to load account." ]
        , errorBanner errorMsg
        ]
    Loaded d ->
      detailView d editProfile editMetadata setDialog host errorMsg savePending links

detailView :: AccountWithDetails -> Maybe EditProfileForm -> Maybe EditMetadataForm -> Maybe SetUsernameDialog -> RemoteData String -> Maybe String -> Boolean -> LinksModel -> Html Message
detailView d editProfile editMetadata setDialog host errorMsg savePending links =
  let
    AccountResponse acc = d.account
    -- 停止中・所有者の BAN 中 (どちらも moderation あり) は、連携の帯を出して行を薄くする
    suspended = isJust acc.moderation
  in
    case links.screen of
      -- 連携先の詳細 (b3) と解除の確認 (b5) は URL を変えず、この画面の中身を入れ替える
      ScreenList -> listView d editProfile editMetadata setDialog host errorMsg savePending links acc suspended
      _ ->
        HE.div [ HA.class' "space-y-2.5 sm:space-y-4" ]
          [ L.detailScreen links, L.toastView links ]

listView :: forall r. AccountWithDetails -> Maybe EditProfileForm -> Maybe EditMetadataForm -> Maybe SetUsernameDialog -> RemoteData String -> Maybe String -> Boolean -> LinksModel -> { id :: String, name :: String, isBot :: Boolean, publicKey :: Maybe String, createdAt :: String | r } -> Boolean -> Html Message
listView d editProfile editMetadata setDialog host errorMsg savePending links acc suspended =
  HE.div [ HA.class' "space-y-2.5 sm:space-y-4" ]
    ( unsetNotice d.profile
        <>
          [ profileCard (U.hostText host) acc d.profile suspended links
          , case setDialog of
              Just _ -> HE.div [ HA.class' "hidden" ] []
              Nothing -> errorBanner errorMsg
          , L.linksSection suspended links
          -- 既存の欄はモック B v3 どおり、畳んだ行 (既定は閉じる) にする
          , collapsible "profile" "Profile"
              [ case editProfile of
                  Just form -> editProfileSection form savePending
                  Nothing -> profileSection d.profile
              ]
          , collapsible "metadata" "メタデータ" [ metadataSection d.metadata editMetadata savePending ]
          , collapsible "settings" "設定" [ accountInfoSection acc ]
          ]
        <> case setDialog of
          Just dialog -> [ setUsernameModal dialog host errorMsg savePending ]
          Nothing -> []
        <> [ L.toastView links ]
    )

-- | 畳んだ欄 (<details>)。開閉はブラウザに任せ、モデルには持たない
collapsible :: String -> String -> Array (Html Message) -> Html Message
collapsible key title body =
  HE.details [ HA.class' (T.surface <> " group"), HA.createAttribute "data-testid" ("section-" <> key) ]
    [ HE.summary [ HA.class' ("flex items-center gap-1.5 px-3.5 py-[9px] cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden " <> T.textMuted) ]
        [ HE.h2 [ HA.class' "flex-1 text-[13px] font-normal" ] [ HE.text title ]
        , HE.span [ HA.class' "inline-flex transition-transform group-open:rotate-180" ] [ L.chevronIcon ]
        ]
    , HE.div [ HA.class' "px-3 pb-3 sm:px-4 sm:pb-4" ] body
    ]

-- | One-line, non-dismissible notice for a profile that has no username yet.
-- | Always one element, so that the collapsed sections below keep their positions (and their open state) when it goes.
unsetNotice :: Maybe ProfileResponse -> Array (Html Message)
unsetNotice = case _ of
  Just (ProfileResponse { username: Nothing }) ->
    [ HE.div
        [ HA.class' ("flex items-center gap-3 border border-warning/35 bg-warning/10 px-3 py-2 text-sm " <> T.roundedTheme)
        , HA.createAttribute "role" "status"
        ]
        [ HE.span [ HA.class' "flex-1" ] [ HE.text "⚠ ユーザー名が未設定です" ]
        , HE.button [ HA.type' "button", HA.class' (T.textAccent <> " underline hover:opacity-80"), HA.onClick OpenSetUsername ] [ HE.text "設定する" ]
        ]
    ]
  _ -> [ HE.div [ HA.class' "hidden" ] [] ]

-- | The one-time username dialog: inputs, then the "cannot be changed" confirmation.
setUsernameModal :: SetUsernameDialog -> RemoteData String -> Maybe String -> Boolean -> Html Message
setUsernameModal dialog host errorMsg savePending =
  case dialog.step of
    StepConfirm ->
      U.modalFrame "set-username-title" "confirm"
        (U.confirmBody "set-username-title" "このユーザー名にしますか？" (if savePending then "設定中..." else "設定") (U.hostText host) dialog.username.value BackSetUsername ConfirmSetUsername)
    StepInput ->
      U.modalFrame "set-username-title" "input"
        [ U.modalTitle "set-username-title" "ユーザー名を設定"
        , U.errorBanner errorMsg
        , U.usernameInput "set" true dialog.username host SetSetUsernameInput (RecheckUsername ForExistingProfile)
        , U.buttonRow
            [ U.outlineButton "キャンセル" CloseSetUsername
            , U.primaryButton "設定" (not (isAvailable dialog.username.value dialog.username.verdict && U.hostReady host) || savePending) ReviewSetUsername
            ]
        ]

errorBanner :: Maybe String -> Html Message
errorBanner = case _ of
  Nothing -> HE.div [ HA.class' "hidden" ] []
  Just msg ->
    HE.div [ HA.class' ("px-4 py-3 text-sm " <> T.roundedTheme <> " " <> T.textError <> " border " <> T.borderTheme <> " bg-red-500/10") ]
      [ HE.text msg ]

-- | モック B v3 の Profile のカード: 短いバナー・アイコン・名前・handle・組織の役割・停止の帯
profileCard :: forall r. Maybe String -> { name :: String, isBot :: Boolean | r } -> Maybe ProfileResponse -> Boolean -> LinksModel -> Html Message
profileCard host acc profile suspended links =
  HE.div [ HA.class' (T.surface <> " overflow-hidden") ]
    [ bannerSection profile
    , profileHeader host acc profile links
    , L.suspendedBand suspended links
    ]

-- Banner (image or gradient fallback)
bannerSection :: Maybe ProfileResponse -> Html Message
bannerSection profile =
  let
    bannerUrl = case profile of
      Just (ProfileResponse p) -> p.bannerUrl
      Nothing -> Nothing
  in
    case bannerUrl of
      Just url ->
        HE.div [ HA.class' "w-full h-[52px] bg-cover bg-center", HA.createAttribute "style" ("background-image: url(" <> url <> ")") ]
          []
      Nothing ->
        HE.div [ HA.class' "w-full h-[52px] bg-gradient-to-r from-accent/30 to-accent/10" ]
          []

-- Icon + display name + @handle (+ the viewer's role in an organization)
profileHeader :: forall r. Maybe String -> { name :: String, isBot :: Boolean | r } -> Maybe ProfileResponse -> LinksModel -> Html Message
profileHeader host acc profile links =
  let
    displayName = case profile of
      Just (ProfileResponse p) -> fromMaybe (fromMaybe "名前未設定" p.username) p.displayName
      Nothing -> "名前未設定"
    iconUrl = case profile of
      Just (ProfileResponse p) -> p.iconUrl
      Nothing -> Nothing
    username = case profile of
      Just (ProfileResponse p) -> p.username
      Nothing -> Nothing
    hasProfile = case profile of
      Just _ -> true
      Nothing -> false
  in
    HE.div [ HA.class' "flex items-start gap-2.5 px-3.5 pb-2.5" ]
      [ iconView iconUrl displayName
      , HE.div [ HA.class' "pt-[5px] min-w-0" ]
          [ HE.h1 [ HA.class' ("text-lg font-semibold " <> T.textHeading) ]
              [ HE.text displayName ]
          , HE.div [ HA.class' "flex items-center gap-2 text-xs" ]
              [ case username of
                  Just name -> HE.span [ HA.class' ("font-mono break-all " <> T.textMuted) ] [ HE.text ("@" <> name <> maybe "" (\h -> "@" <> h) host) ]
                  Nothing | hasProfile -> HE.span [ HA.class' T.textWarning ] [ HE.text "ユーザー名未設定" ]
                  Nothing -> HE.text ""
              , if acc.isBot then HE.span [ HA.class' ("px-2 py-0.5 text-xs font-medium " <> T.bgAccent <> " text-white " <> T.roundedTheme) ]
                  [ HE.text "Bot" ]
                else HE.text ""
              ]
          , L.orgLine links
          ]
      ]

iconView :: Maybe String -> String -> Html Message
iconView mbUrl name =
  case mbUrl of
    Just url ->
      HE.img [ HA.class' "w-[50px] h-[50px] -mt-[18px] shrink-0 border-[3px] border-bg-surface rounded-xl object-cover", HA.src url, HA.alt name ]
    Nothing ->
      HE.div [ HA.class' ("w-[50px] h-[50px] -mt-[18px] shrink-0 border-[3px] border-bg-surface rounded-xl flex items-center justify-center text-xl font-bold text-bg-secondary " <> T.bgAccent) ]
        [ HE.text (toUpper (take 1 name)) ]

-- Summary / bio (read-only) with edit button
profileSection :: Maybe ProfileResponse -> Html Message
profileSection profile =
  HE.div_
    [ HE.div [ HA.class' "flex items-center justify-end mb-2" ]
        [ HE.button
            [ HA.class' ("px-3 py-1 text-xs font-medium " <> T.textAccent <> " border " <> T.borderTheme <> " " <> T.roundedTheme <> " hover:opacity-80 transition-opacity")
            , HA.onClick StartEditProfile
            ]
            [ HE.text "Edit" ]
        ]
    , case profile of
        Just (ProfileResponse p) ->
          HE.div [ HA.class' "space-y-2" ]
            [ usernameRow p.username
            , profileRow "Display Name" (fromMaybe "—" p.displayName)
            , profileRow "Summary" (fromMaybe "—" p.summary)
            , profileRow "Icon URL" (fromMaybe "—" p.iconUrl)
            , profileRow "Banner URL" (fromMaybe "—" p.bannerUrl)
            ]
        Nothing ->
          HE.p [ HA.class' (T.textMuted <> " text-sm") ]
            [ HE.text "No profile set. Click Edit to create one." ]
    ]

-- | Set: "@name" with a lock (it can never change). Unset: a button that opens the one-time dialog.
usernameRow :: Maybe String -> Html Message
usernameRow = case _ of
  Just name ->
    profileRowHtml "ユーザー名"
      ( HE.span [ HA.class' "flex items-center gap-1.5" ]
          [ HE.span [ HA.class' "font-mono" ] [ HE.text ("@" <> name) ]
          , HE.span [ HA.createAttribute "title" "変更不可", HA.createAttribute "aria-label" "変更不可" ] [ HE.text "🔒" ]
          ]
      )
  Nothing ->
    profileRowHtml "ユーザー名"
      ( HE.button
          [ HA.type' "button"
          , HA.class' ("px-3 py-1 text-xs font-medium " <> T.textAccent <> " border " <> T.borderTheme <> " " <> T.roundedTheme <> " hover:opacity-80 transition-opacity")
          , HA.createAttribute "data-dialog-return" "true"
          , HA.onClick OpenSetUsername
          ]
          [ HE.text "設定" ]
      )

profileRowHtml :: String -> Html Message -> Html Message
profileRowHtml label value =
  HE.div [ HA.class' ("flex items-start gap-3 py-1.5 border-b last:border-0 " <> T.borderTheme) ]
    [ HE.span [ HA.class' ("text-sm font-medium min-w-[100px] shrink-0 " <> T.textMuted) ]
        [ HE.text label ]
    , HE.span [ HA.class' ("text-sm break-all " <> T.textPrimary) ]
        [ value ]
    ]

profileRow :: String -> String -> Html Message
profileRow label value =
  HE.div [ HA.class' ("flex items-start gap-3 py-2 border-b last:border-0 " <> T.borderTheme) ]
    [ HE.span [ HA.class' ("text-sm font-medium min-w-[100px] shrink-0 " <> T.textMuted) ]
        [ HE.text label ]
    , HE.span [ HA.class' ("text-sm break-all " <> T.textPrimary) ]
        [ HE.text value ]
    ]

-- Profile edit form (inline)
editProfileSection :: EditProfileForm -> Boolean -> Html Message
editProfileSection form savePending =
  HE.div_
    [ HE.div [ HA.class' "flex items-center justify-between mb-4" ]
        [ HE.h3 [ HA.class' ("text-lg font-semibold " <> T.textHeading) ]
            [ HE.text "Edit Profile" ]
        , HE.div [ HA.class' "flex gap-2" ]
            [ HE.button
                [ HA.class' ("px-3 py-1 text-xs font-medium " <> T.textMuted <> " border " <> T.borderTheme <> " " <> T.roundedTheme <> " hover:opacity-80 transition-opacity")
                , HA.onClick CancelEditProfile
                , HA.disabled savePending
                ]
                [ HE.text "Cancel" ]
            , HE.button
                [ HA.class' ("px-3 py-1 text-xs font-medium text-white " <> T.bgAccent <> " " <> T.hoverBgAccent <> " " <> T.roundedTheme <> " transition-colors" <> if savePending then " opacity-50 cursor-not-allowed" else "")
                , HA.onClick SaveProfile
                , HA.disabled savePending
                ]
                [ HE.text (if savePending then "Saving..." else "Save") ]
            ]
        ]
    , HE.div [ HA.class' "space-y-3" ]
        [ editField "Display Name" form.displayName SetEditProfileDisplayName
        , editTextarea "Summary" form.summary SetEditProfileSummary
        , editField "Icon URL" form.iconUrl SetEditProfileIconUrl
        , editField "Banner URL" form.bannerUrl SetEditProfileBannerUrl
        ]
    ]

editField :: String -> String -> (String -> Message) -> Html Message
editField label value handler =
  HE.div [ HA.class' "space-y-1" ]
    [ HE.label [ HA.class' ("block text-xs font-medium " <> T.textMuted) ]
        [ HE.text label ]
    , HE.input
        [ HA.class' inputClass
        , HA.type' "text"
        , HA.value value
        , HA.onInput handler
        ]
    ]

editTextarea :: String -> String -> (String -> Message) -> Html Message
editTextarea label value handler =
  HE.div [ HA.class' "space-y-1" ]
    [ HE.label [ HA.class' ("block text-xs font-medium " <> T.textMuted) ]
        [ HE.text label ]
    , HE.textarea
        [ HA.class' (inputClass <> " min-h-[80px] resize-y")
        , HA.value value
        , HA.onInput handler
        ]
        []
    ]

-- Metadata key-value pairs with CRUD
metadataSection :: Array MetadataResponse -> Maybe EditMetadataForm -> Boolean -> Html Message
metadataSection metadata editForm savePending =
  HE.div_
    [ HE.div [ HA.class' "flex items-center justify-end mb-3" ]
        [ case editForm of
            Just _ -> HE.text ""
            Nothing ->
              HE.button
                [ HA.class' ("px-3 py-1 text-xs font-medium " <> T.textAccent <> " border " <> T.borderTheme <> " " <> T.roundedTheme <> " hover:opacity-80 transition-opacity")
                , HA.onClick StartAddMetadata
                ]
                [ HE.text "+ Add" ]
        ]
    , if Array.null metadata && editForm == Nothing then HE.p [ HA.class' (T.textMuted <> " text-sm") ] [ HE.text "No metadata yet." ]
      else HE.div [ HA.class' "space-y-2" ] (map (metadataRow editForm savePending) metadata)
    , case editForm of
        Just form -> editMetadataSection form savePending
        Nothing -> HE.text ""
    ]

metadataRow :: Maybe EditMetadataForm -> Boolean -> MetadataResponse -> Html Message
metadataRow editForm savePending (MetadataResponse m) =
  let
    isEditing = case editForm of
      Just f -> f.id == Just m.nanoid
      Nothing -> false
  in
    if isEditing then HE.text "" -- Shown via editMetadataSection
    else
      HE.div [ HA.class' ("flex items-center gap-3 py-2 border-b last:border-0 " <> T.borderTheme) ]
        [ HE.span [ HA.class' ("text-sm font-medium min-w-[100px] " <> T.textMuted) ]
            [ HE.text m.label ]
        , HE.span [ HA.class' ("text-sm flex-1 " <> T.textPrimary) ]
            [ HE.text m.content ]
        , HE.div [ HA.class' "flex gap-1 shrink-0" ]
            [ HE.button
                [ HA.class' ("px-2 py-0.5 text-xs " <> T.textAccent <> " hover:opacity-80" <> if savePending then " opacity-50 cursor-not-allowed" else "")
                , HA.onClick (StartEditMetadata m.nanoid)
                , HA.disabled savePending
                ]
                [ HE.text "Edit" ]
            , HE.button
                [ HA.class' ("px-2 py-0.5 text-xs " <> T.textError <> " hover:opacity-80" <> if savePending then " opacity-50 cursor-not-allowed" else "")
                , HA.onClick (DeleteMetadata m.nanoid)
                , HA.disabled savePending
                ]
                [ HE.text "Delete" ]
            ]
        ]

-- Metadata add/edit form (inline, shown below the list)
editMetadataSection :: EditMetadataForm -> Boolean -> Html Message
editMetadataSection form savePending =
  HE.div [ HA.class' ("mt-3 p-3 border " <> T.borderTheme <> " " <> T.roundedTheme <> " space-y-3") ]
    [ HE.div [ HA.class' "flex gap-3" ]
        [ HE.div [ HA.class' "flex-1 space-y-1" ]
            [ HE.label [ HA.class' ("block text-xs font-medium " <> T.textMuted) ]
                [ HE.text "Label" ]
            , HE.input
                [ HA.class' inputClass
                , HA.type' "text"
                , HA.placeholder "e.g. Website"
                , HA.value form.label
                , HA.onInput SetMetadataLabel
                ]
            ]
        , HE.div [ HA.class' "flex-1 space-y-1" ]
            [ HE.label [ HA.class' ("block text-xs font-medium " <> T.textMuted) ]
                [ HE.text "Content" ]
            , HE.input
                [ HA.class' inputClass
                , HA.type' "text"
                , HA.placeholder "e.g. https://example.com"
                , HA.value form.content
                , HA.onInput SetMetadataContent
                ]
            ]
        ]
    , HE.div [ HA.class' "flex gap-2 justify-end" ]
        [ HE.button
            [ HA.class' ("px-3 py-1 text-xs font-medium " <> T.textMuted <> " border " <> T.borderTheme <> " " <> T.roundedTheme <> " hover:opacity-80 transition-opacity")
            , HA.onClick CancelMetadata
            , HA.disabled savePending
            ]
            [ HE.text "Cancel" ]
        , HE.button
            [ HA.class' ("px-3 py-1 text-xs font-medium text-white " <> T.bgAccent <> " " <> T.hoverBgAccent <> " " <> T.roundedTheme <> " transition-colors" <> if savePending then " opacity-50 cursor-not-allowed" else "")
            , HA.onClick SaveMetadata
            , HA.disabled (trim form.label == "" || trim form.content == "" || savePending)
            ]
            [ HE.text (if savePending then "Saving..." else "Save") ]
        ]
    ]

-- Account settings / info
accountInfoSection :: forall r. { id :: String, name :: String, publicKey :: Maybe String, createdAt :: String | r } -> Html Message
accountInfoSection acc =
  HE.div_
    [ HE.div [ HA.class' "space-y-2" ]
        ( [ infoRow "Account 名" acc.name, infoRow "ID" acc.id ]
            <> maybe [] (\key -> if key == "" then [] else [ infoRow "Public Key" key ]) acc.publicKey
            <> [ infoRow "Created" (formatDate acc.createdAt) ]
        )
    ]

infoRow :: String -> String -> Html Message
infoRow label value =
  HE.div [ HA.class' ("flex items-center gap-3 py-2 border-b last:border-0 " <> T.borderTheme) ]
    [ HE.span [ HA.class' ("text-sm font-medium min-w-[100px] " <> T.textMuted) ]
        [ HE.text label ]
    , HE.span [ HA.class' ("text-sm font-mono " <> T.textPrimary) ]
        [ HE.text value ]
    ]

inputClass :: String
inputClass = "w-full px-3 py-2 text-sm border " <> T.borderTheme <> " " <> T.bgSurface <> " " <> T.textPrimary <> " " <> T.roundedTheme <> " focus:outline-none focus:ring-2 focus:ring-accent/50"
