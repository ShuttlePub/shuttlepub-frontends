// ============================================================
// Profile の連携 (フロー B) の GraphQL リゾルバとエラー写像
// 権限・可否の判断は Emumet (サーバー) が行い、BFF はその値をそのまま返す (再計算しない)。
// Emumet の problem+json の code を extensions.code に写す (UI が別々に扱う。HTTP ステータスの写しではない):
//   FORBIDDEN (403) / NOT_FOUND (404) / LINK_ALREADY_UNLINKED (409) / PRIVATE_NOT_REQUESTED (422) /
//   TEMPORARILY_UNAVAILABLE (503・ネットワーク断・時間切れ。retryable=true) /
//   INVALID_UPSTREAM_RESPONSE (契約に反する応答) / UPSTREAM_ERROR (その他の上流エラー。retryable=true) /
//   UNAUTHENTICATED (401)
// real の BFF は X-Organization-Id を送らない (組織コンテキストの切替は後続のフロー)。
// 分類済みエラーに originalError を付けない (Yoga が INTERNAL_SERVER_ERROR にマスクして区別が消えるため)。
// 上流の本文は公開しない。
// ============================================================

import { GraphQLError } from "graphql";
import { EmumetApiError } from "./emumet/client.ts";
import { EmumetLinkRejectedError, type ProfileLink } from "./emumet/profile-links.ts";
import { EmumetInvalidResponseError, EmumetUnavailableError } from "./emumet/registration-gate.ts";
import { requireEmumet, type GraphQLContext } from "./context.ts";

export type ProfileLinkErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "LINK_ALREADY_UNLINKED"
  | "PRIVATE_NOT_REQUESTED"
  | "TEMPORARILY_UNAVAILABLE"
  | "INVALID_UPSTREAM_RESPONSE"
  | "UPSTREAM_ERROR";

function linkError(code: ProfileLinkErrorCode, message: string, extensions: Record<string, unknown> = {}): GraphQLError {
  return new GraphQLError(message, { extensions: { code, ...extensions } });
}

const REJECTION_MESSAGE: Record<EmumetLinkRejectedError["rejection"], string> = {
  FORBIDDEN: "Forbidden",
  NOT_FOUND: "Not found",
  LINK_ALREADY_UNLINKED: "The link is already unlinked",
  PRIVATE_NOT_REQUESTED: "The private setting was not requested by the service",
};

/** 連携管理の失敗を GraphQLError にする。分類できないもの (想定外の例外) は INTERNAL_SERVER_ERROR */
export function classifyProfileLinkError(error: unknown): GraphQLError {
  if (error instanceof GraphQLError) return error;
  if (error instanceof EmumetLinkRejectedError) return linkError(error.rejection, REJECTION_MESSAGE[error.rejection]);
  if (error instanceof EmumetUnavailableError) {
    return linkError("TEMPORARILY_UNAVAILABLE", "Emumet API is temporarily unavailable", { retryable: true });
  }
  if (error instanceof EmumetInvalidResponseError) {
    console.warn(`profile links: ${error.message}`);
    return linkError("INVALID_UPSTREAM_RESPONSE", "Emumet API returned a response that violates its contract");
  }
  if (error instanceof EmumetApiError) {
    if (error.status === 401) return linkError("UNAUTHENTICATED", "Unauthenticated", { upstreamStatus: 401 });
    return linkError("UPSTREAM_ERROR", "Emumet API returned an unexpected error", { upstreamStatus: error.status, retryable: true });
  }
  return new GraphQLError("Internal server error", {
    extensions: { code: "INTERNAL_SERVER_ERROR" },
    originalError: error instanceof Error ? error : undefined,
  });
}

async function withLinkErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw classifyProfileLinkError(error);
  }
}

export const profileLinksResolvers = {
  Query: {
    profileLinks: (_parent: unknown, args: { profileId: string }, context: GraphQLContext) =>
      withLinkErrors(() => requireEmumet(context).listProfileLinks(args.profileId)),
  },
  Mutation: {
    setProfileLinkPrivate: (
      _parent: unknown,
      args: { profileId: string; linkId: string; enabled: boolean },
      context: GraphQLContext,
    ): Promise<ProfileLink> =>
      withLinkErrors(() => requireEmumet(context).setProfileLinkPrivate(args.profileId, args.linkId, args.enabled)),
    unlinkProfileLink: async (
      _parent: unknown,
      args: { profileId: string; linkId: string },
      context: GraphQLContext,
    ): Promise<boolean> => {
      await withLinkErrors(() => requireEmumet(context).unlinkProfileLink(args.profileId, args.linkId));
      return true;
    },
  },
};
