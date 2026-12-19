module Generated.Schema.Gql.Enum.ProfileLinkStatus where

import Prelude

import Data.Argonaut.Decode (class DecodeJson, JsonDecodeError(..), decodeJson)
import Data.Argonaut.Encode (class EncodeJson, encodeJson)
import Data.Bounded (class Bounded)
import Data.Enum (class Enum, class BoundedEnum, Cardinality(..))
import Data.Either (Either(..))
import Data.Function (on)
import Data.Maybe (Maybe(..))
import GraphQL.Client.ToGqlString (class GqlArgString)
import GraphQL.Hasura.Decode (class DecodeHasura)
import GraphQL.Hasura.Encode (class EncodeHasura)

-- | ACTIVE 連携中 / STOPPED 運営により切断 (操作できない) / UNLINKED 解除済み (本人の解除と、無効化による自動解除)
data ProfileLinkStatus
  = ACTIVE
  | STOPPED
  | UNLINKED

instance eqProfileLinkStatus :: Eq ProfileLinkStatus where
  eq = eq `on` show

instance ordProfileLinkStatus :: Ord ProfileLinkStatus where
  compare = compare `on` show

instance gqlArgStringProfileLinkStatus :: GqlArgString ProfileLinkStatus where
  toGqlArgStringImpl = show

instance decodeJsonProfileLinkStatus :: DecodeJson ProfileLinkStatus where
  decodeJson = decodeJson >=> case _ of
    "ACTIVE" -> pure ACTIVE
    "STOPPED" -> pure STOPPED
    "UNLINKED" -> pure UNLINKED
    s -> Left $ TypeMismatch $ "Not a ProfileLinkStatus: " <> s

instance encodeJsonProfileLinkStatus :: EncodeJson ProfileLinkStatus where
  encodeJson = show >>> encodeJson

instance decdoeHasuraProfileLinkStatus :: DecodeHasura ProfileLinkStatus where
  decodeHasura = decodeJson

instance encodeHasuraProfileLinkStatus :: EncodeHasura ProfileLinkStatus where
  encodeHasura = encodeJson

instance showProfileLinkStatus :: Show ProfileLinkStatus where
  show a = case a of
    ACTIVE -> "ACTIVE"
    STOPPED -> "STOPPED"
    UNLINKED -> "UNLINKED"

instance enumProfileLinkStatus :: Enum ProfileLinkStatus where
  succ a = case a of
    ACTIVE -> Just STOPPED
    STOPPED -> Just UNLINKED
    UNLINKED -> Nothing
  pred a = case a of
    ACTIVE -> Nothing
    STOPPED -> Just ACTIVE
    UNLINKED -> Just STOPPED

instance boundedProfileLinkStatus :: Bounded ProfileLinkStatus where
  top = UNLINKED
  bottom = ACTIVE

instance boundedEnumProfileLinkStatus :: BoundedEnum ProfileLinkStatus where
  cardinality = Cardinality 3
  toEnum a = case a of
    0 -> Just ACTIVE
    1 -> Just STOPPED
    2 -> Just UNLINKED
    _ -> Nothing
  fromEnum a = case a of
    ACTIVE -> 0
    STOPPED -> 1
    UNLINKED -> 2

