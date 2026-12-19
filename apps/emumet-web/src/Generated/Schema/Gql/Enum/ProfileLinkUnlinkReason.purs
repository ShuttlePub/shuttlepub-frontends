module Generated.Schema.Gql.Enum.ProfileLinkUnlinkReason where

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

data ProfileLinkUnlinkReason
  = OWNER
  | OPERATOR
  | ACCOUNT_DEACTIVATED

instance eqProfileLinkUnlinkReason :: Eq ProfileLinkUnlinkReason where
  eq = eq `on` show

instance ordProfileLinkUnlinkReason :: Ord ProfileLinkUnlinkReason where
  compare = compare `on` show

instance gqlArgStringProfileLinkUnlinkReason :: GqlArgString ProfileLinkUnlinkReason where
  toGqlArgStringImpl = show

instance decodeJsonProfileLinkUnlinkReason :: DecodeJson ProfileLinkUnlinkReason where
  decodeJson = decodeJson >=> case _ of
    "OWNER" -> pure OWNER
    "OPERATOR" -> pure OPERATOR
    "ACCOUNT_DEACTIVATED" -> pure ACCOUNT_DEACTIVATED
    s -> Left $ TypeMismatch $ "Not a ProfileLinkUnlinkReason: " <> s

instance encodeJsonProfileLinkUnlinkReason :: EncodeJson ProfileLinkUnlinkReason where
  encodeJson = show >>> encodeJson

instance decdoeHasuraProfileLinkUnlinkReason :: DecodeHasura ProfileLinkUnlinkReason where
  decodeHasura = decodeJson

instance encodeHasuraProfileLinkUnlinkReason :: EncodeHasura ProfileLinkUnlinkReason where
  encodeHasura = encodeJson

instance showProfileLinkUnlinkReason :: Show ProfileLinkUnlinkReason where
  show a = case a of
    OWNER -> "OWNER"
    OPERATOR -> "OPERATOR"
    ACCOUNT_DEACTIVATED -> "ACCOUNT_DEACTIVATED"

instance enumProfileLinkUnlinkReason :: Enum ProfileLinkUnlinkReason where
  succ a = case a of
    OWNER -> Just OPERATOR
    OPERATOR -> Just ACCOUNT_DEACTIVATED
    ACCOUNT_DEACTIVATED -> Nothing
  pred a = case a of
    OWNER -> Nothing
    OPERATOR -> Just OWNER
    ACCOUNT_DEACTIVATED -> Just OPERATOR

instance boundedProfileLinkUnlinkReason :: Bounded ProfileLinkUnlinkReason where
  top = ACCOUNT_DEACTIVATED
  bottom = OWNER

instance boundedEnumProfileLinkUnlinkReason :: BoundedEnum ProfileLinkUnlinkReason where
  cardinality = Cardinality 3
  toEnum a = case a of
    0 -> Just OWNER
    1 -> Just OPERATOR
    2 -> Just ACCOUNT_DEACTIVATED
    _ -> Nothing
  fromEnum a = case a of
    OWNER -> 0
    OPERATOR -> 1
    ACCOUNT_DEACTIVATED -> 2

