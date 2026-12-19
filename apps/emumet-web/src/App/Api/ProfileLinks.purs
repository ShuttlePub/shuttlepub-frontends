-- | Profile の連携の管理 (フロー B) の GraphQL 呼び出し (BFF /graphql)。
-- | エラーは extensions.code で LinkError に分類する (権限・対象・解除済み・要求なし・一時障害を混同しない)。
module App.Api.ProfileLinks
  ( fetchLinks
  , setPrivate
  , unlinkLink
  , errorFromCode
  ) where

import Prelude

import App.Links.Types (Collection, Link, LinkError(..), LinkStatus(..), LinksData, OrgRole(..), UnlinkReason(..))
import Data.Argonaut.Core (Json)
import Data.Argonaut.Decode (class DecodeJson, decodeJson, (.:))
import Data.Array (head, null)
import Data.Either (Either(..), hush)
import Data.Maybe (Maybe(..))
import Data.Newtype (unwrap)
import Effect.Aff (Aff, Error, try)
import Generated.Schema.Gql (Mutation, Query)
import Generated.Schema.Gql.Enum.ProfileLinkOrgRole as Role
import Generated.Schema.Gql.Enum.ProfileLinkStatus as Status
import Generated.Schema.Gql.Enum.ProfileLinkUnlinkReason as Reason
import GraphQL.Client.Args (Args(..))
import GraphQL.Client.BaseClients.Affjax.Web (AffjaxWebClient(..))
import GraphQL.Client.ID (ID(..))
import GraphQL.Client.Query (mutationJson, queryJson)
import GraphQL.Client.Types (Client(..), GqlResJson(..))
import Type.Data.List (Nil')
import Type.Proxy (Proxy)

queryClient :: Client AffjaxWebClient { directives :: Proxy Nil', query :: Query | () }
queryClient = Client (AffjaxWebClient "/graphql" [])

mutationClient :: Client AffjaxWebClient { directives :: Proxy Nil', mutation :: Mutation | () }
mutationClient = Client (AffjaxWebClient "/graphql" [])

-- ---------------------------------------------------------------------------
-- 応答の分類
-- ---------------------------------------------------------------------------

-- | BFF の extensions.code → 失敗の種別。UPSTREAM_ERROR と TEMPORARILY_UNAVAILABLE はリトライできる失敗
errorFromCode :: Maybe String -> LinkError
errorFromCode = case _ of
  Just "UNAUTHENTICATED" -> Unauthenticated
  Just "FORBIDDEN" -> Forbidden
  Just "NOT_FOUND" -> NotFound
  Just "LINK_ALREADY_UNLINKED" -> AlreadyUnlinked
  Just "PRIVATE_NOT_REQUESTED" -> PrivateNotRequested
  Just "TEMPORARILY_UNAVAILABLE" -> Retryable
  Just "UPSTREAM_ERROR" -> Retryable
  _ -> Unexpected

firstErrorCode :: Array Json -> Maybe String
firstErrorCode errs = do
  err <- head errs
  obj <- hush (decodeJson err)
  extensions <- hush (obj .: "extensions")
  hush (extensions .: "code")

-- | GraphQL 応答を、errors があればその分類、無ければ data の decode 結果にする
classify :: forall schema query res a. DecodeJson a => Either Error (GqlResJson schema query res) -> Either LinkError a
classify = case _ of
  -- BFF に届かない (ネットワーク断・タイムアウト) はリトライできる失敗として扱う
  Left _ -> Left Retryable
  Right (GqlResJson json) -> case hush (decodeJson json) of
    Nothing -> Left Unexpected
    Just obj -> case hush (obj .: "errors") :: Maybe (Array Json) of
      Just errs | not (null errs) -> Left (errorFromCode (firstErrorCode errs))
      _ -> case hush (obj .: "data") >>= (hush <<< decodeJson) of
        Just a -> Right a
        Nothing -> Left Unexpected

-- ---------------------------------------------------------------------------
-- 選択するフィールドと変換
-- ---------------------------------------------------------------------------

linkSelection =
  { id: unit
  , status: unit
  , unlinkReason: unit
  , serviceName: unit
  , official: unit
  , origin: unit
  , connectUrl: unit
  , linkedAt: unit
  , unlinkedAt: unit
  , permissions: { sign: unit, receive: unit, receivePrivate: unit, collection: unit }
  , privateRequested: unit
  , relinkAvailable: unit
  }

type RawLink =
  { id :: ID
  , status :: Status.ProfileLinkStatus
  , unlinkReason :: Maybe Reason.ProfileLinkUnlinkReason
  , serviceName :: Maybe String
  , official :: Boolean
  , origin :: String
  , connectUrl :: Maybe String
  , linkedAt :: String
  , unlinkedAt :: Maybe String
  , permissions :: { sign :: Boolean, receive :: Boolean, receivePrivate :: Boolean, collection :: Boolean }
  , privateRequested :: Boolean
  , relinkAvailable :: Boolean
  }

toStatus :: Status.ProfileLinkStatus -> LinkStatus
toStatus = case _ of
  Status.ACTIVE -> Active
  Status.STOPPED -> Stopped
  Status.UNLINKED -> Unlinked

toReason :: Reason.ProfileLinkUnlinkReason -> UnlinkReason
toReason = case _ of
  Reason.OWNER -> ByOwner
  Reason.OPERATOR -> ByOperator
  Reason.ACCOUNT_DEACTIVATED -> ByAccountDeactivated

toRole :: Role.ProfileLinkOrgRole -> OrgRole
toRole = case _ of
  Role.OWNER -> RoleOwner
  Role.ADMIN -> RoleAdmin
  Role.MEMBER -> RoleMember

toLink :: RawLink -> Link
toLink raw =
  { id: unwrap raw.id
  , status: toStatus raw.status
  , unlinkReason: map toReason raw.unlinkReason
  , serviceName: raw.serviceName
  , official: raw.official
  , origin: raw.origin
  , connectUrl: raw.connectUrl
  , linkedAt: raw.linkedAt
  , unlinkedAt: raw.unlinkedAt
  , permissions: raw.permissions
  , privateRequested: raw.privateRequested
  , relinkAvailable: raw.relinkAvailable
  }

type RawLinks =
  { viewer :: { canManage :: Boolean, orgRole :: Maybe Role.ProfileLinkOrgRole, orgName :: Maybe String }
  , collection :: Maybe { linkId :: ID, origin :: String }
  , items :: Array RawLink
  }

toCollection :: { linkId :: ID, origin :: String } -> Collection
toCollection raw = { linkId: unwrap raw.linkId, origin: raw.origin }

toLinksData :: RawLinks -> LinksData
toLinksData raw =
  { viewer: { canManage: raw.viewer.canManage, orgRole: map toRole raw.viewer.orgRole, orgName: raw.viewer.orgName }
  , collection: map toCollection raw.collection
  , items: map toLink raw.items
  }

-- ---------------------------------------------------------------------------
-- Query / Mutation
-- ---------------------------------------------------------------------------

-- | この Profile の連携の一覧 (解除済み・停止の行を含む。どの行を出すかはサーバーが決める)
fetchLinks :: String -> Aff (Either LinkError LinksData)
fetchLinks profileId = do
  result <- try $ queryJson identity queryClient "ProfileLinks"
    { profileLinks:
        { profileId: ID profileId } `Args`
          { viewer: { canManage: unit, orgRole: unit, orgName: unit }
          , collection: { linkId: unit, origin: unit }
          , items: linkSelection
          }
    }
  pure $ map (\(r :: { profileLinks :: RawLinks }) -> toLinksData r.profileLinks) (classify result)

-- | 非公開の受け取りを enabled にする。変更後の 1 行を返す (同じ値なら何も書かれずに成功する)
setPrivate :: String -> String -> Boolean -> Aff (Either LinkError Link)
setPrivate profileId linkId enabled = do
  result <- try $ mutationJson identity mutationClient "SetProfileLinkPrivate"
    { setProfileLinkPrivate:
        { profileId: ID profileId, linkId: ID linkId, enabled } `Args` linkSelection
    }
  pure $ map (\(r :: { setProfileLinkPrivate :: RawLink }) -> toLink r.setProfileLinkPrivate) (classify result)

-- | 連携を解除する。この要求で解除したときだけ成功し、既に解除済みは AlreadyUnlinked
unlinkLink :: String -> String -> Aff (Either LinkError Unit)
unlinkLink profileId linkId = do
  result <- try $ mutationJson identity mutationClient "UnlinkProfileLink"
    { unlinkProfileLink: { profileId: ID profileId, linkId: ID linkId } `Args` unit
    }
  pure $ map (\(_ :: { unlinkProfileLink :: Boolean }) -> unit) (classify result)
