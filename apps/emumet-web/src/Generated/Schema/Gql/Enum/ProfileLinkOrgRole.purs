module Generated.Schema.Gql.Enum.ProfileLinkOrgRole where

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

-- | 組織の Profile での見る人の role。個人の Profile では null
data ProfileLinkOrgRole
  = OWNER
  | ADMIN
  | MEMBER

instance eqProfileLinkOrgRole :: Eq ProfileLinkOrgRole where
  eq = eq `on` show

instance ordProfileLinkOrgRole :: Ord ProfileLinkOrgRole where
  compare = compare `on` show

instance gqlArgStringProfileLinkOrgRole :: GqlArgString ProfileLinkOrgRole where
  toGqlArgStringImpl = show

instance decodeJsonProfileLinkOrgRole :: DecodeJson ProfileLinkOrgRole where
  decodeJson = decodeJson >=> case _ of
    "OWNER" -> pure OWNER
    "ADMIN" -> pure ADMIN
    "MEMBER" -> pure MEMBER
    s -> Left $ TypeMismatch $ "Not a ProfileLinkOrgRole: " <> s

instance encodeJsonProfileLinkOrgRole :: EncodeJson ProfileLinkOrgRole where
  encodeJson = show >>> encodeJson

instance decdoeHasuraProfileLinkOrgRole :: DecodeHasura ProfileLinkOrgRole where
  decodeHasura = decodeJson

instance encodeHasuraProfileLinkOrgRole :: EncodeHasura ProfileLinkOrgRole where
  encodeHasura = encodeJson

instance showProfileLinkOrgRole :: Show ProfileLinkOrgRole where
  show a = case a of
    OWNER -> "OWNER"
    ADMIN -> "ADMIN"
    MEMBER -> "MEMBER"

instance enumProfileLinkOrgRole :: Enum ProfileLinkOrgRole where
  succ a = case a of
    OWNER -> Just ADMIN
    ADMIN -> Just MEMBER
    MEMBER -> Nothing
  pred a = case a of
    OWNER -> Nothing
    ADMIN -> Just OWNER
    MEMBER -> Just ADMIN

instance boundedProfileLinkOrgRole :: Bounded ProfileLinkOrgRole where
  top = MEMBER
  bottom = OWNER

instance boundedEnumProfileLinkOrgRole :: BoundedEnum ProfileLinkOrgRole where
  cardinality = Cardinality 3
  toEnum a = case a of
    0 -> Just OWNER
    1 -> Just ADMIN
    2 -> Just MEMBER
    _ -> Nothing
  fromEnum a = case a of
    OWNER -> 0
    ADMIN -> 1
    MEMBER -> 2

