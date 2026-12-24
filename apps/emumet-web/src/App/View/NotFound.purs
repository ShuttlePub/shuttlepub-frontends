module App.View.NotFound (notFound) where

import Prelude

import Flame (Html)
import Flame.Html.Attribute as HA
import Flame.Html.Element as HE
import ShuttlePub.UI.Theme as T

-- | emumet-web の 404 (ページが存在しない・管理者でない人の管理画面)。構造と class は packages/ui の NotFound と同じで、文言だけが日本語
notFound :: forall msg. Html msg
notFound =
  HE.div [ HA.class' "space-y-6 text-center py-20" ]
    [ HE.h1 [ HA.class' ("text-6xl font-bold " <> T.textMuted) ]
        [ HE.text "404" ]
    , HE.p [ HA.class' ("text-lg " <> T.textSecondary) ]
        [ HE.text "ページが見つかりません" ]
    ]
