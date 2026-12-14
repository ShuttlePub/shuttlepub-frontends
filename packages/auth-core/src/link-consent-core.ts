export type LinkMode = "new" | "required" | "skip";

export type LinkCollection = {
  readonly holder: "none" | "same_client" | "other";
  readonly host?: string;
};

export type LinkProfile = {
  readonly profile_id: string;
  readonly display_name: string;
  readonly username: string;
  readonly icon_url: string | null;
  readonly selectable: boolean;
  readonly reason: "org_role" | "profile_unavailable" | null;
  readonly mode: LinkMode | null;
  readonly same_client_link_id: string | null;
  readonly collection: LinkCollection | null;
  readonly private_initial: boolean | null;
  readonly selection_token: string | null;
};

export type LinkGroup =
  | { readonly kind: "personal"; readonly profiles: readonly LinkProfile[] }
  | {
    readonly kind: "organization";
    readonly org_name: string;
    readonly role: "owner" | "admin" | "member";
    readonly profiles: readonly LinkProfile[];
  };

export type LinkClient = {
  readonly client_id: string;
  readonly name: string;
  readonly logo_uri: string | null;
  readonly origin: string;
  readonly official: boolean;
};

export type ShowLinkConsent = {
  readonly type: "show_link_consent";
  readonly client: LinkClient;
  readonly requested: { readonly required: readonly string[]; readonly private: boolean };
  readonly groups: readonly LinkGroup[];
};

export type LinkConsentCommitted = {
  readonly type: "link_consent_committed";
  readonly profile_name: string;
  readonly include_private: boolean;
  readonly resume_token: string;
};

export type LinkSelectionBody = {
  readonly consent_challenge: string;
  readonly submission_id: string;
  readonly profile_id: string;
  readonly selection_token: string;
  readonly include_private?: boolean;
};

export type LinkResumeBody = {
  readonly consent_challenge: string;
  readonly resume_token: string;
};

export type LinkPostBody = LinkSelectionBody | LinkResumeBody;

/** 同意の URL (Profile 作成後に同じタブで戻る先)。challenge の文字種は A-Za-z0-9_-= で、長さは固定しない。 */
export const CONSENT_RETURN_TO_PATTERN = /^\/oauth2\/consent\?consent_challenge=[A-Za-z0-9_=-]+$/;

export function isConsentReturnTo(value: unknown): value is string {
  return typeof value === "string" && CONSENT_RETURN_TO_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProfile(value: unknown): value is LinkProfile {
  if (!isRecord(value)) return false;
  if (typeof value["profile_id"] !== "string" || typeof value["display_name"] !== "string" || typeof value["username"] !== "string") return false;
  if (typeof value["selectable"] !== "boolean") return false;
  const reason = value["reason"];
  if (reason !== null && reason !== "org_role" && reason !== "profile_unavailable") return false;
  const mode = value["mode"];
  if (mode !== null && mode !== "new" && mode !== "required" && mode !== "skip") return false;
  const token = value["selection_token"];
  if (value["selectable"] === true && (typeof token !== "string" || token === "" || mode === null)) return false;
  const collection = value["collection"];
  if (collection !== null && collection !== undefined) {
    if (!isRecord(collection)) return false;
    const holder = collection["holder"];
    if (holder !== "none" && holder !== "same_client" && holder !== "other") return false;
    if (collection["host"] !== undefined && typeof collection["host"] !== "string") return false;
  }
  const privateInitial = value["private_initial"];
  if (privateInitial !== null && privateInitial !== undefined && typeof privateInitial !== "boolean") return false;
  const link = value["same_client_link_id"];
  return link === null || link === undefined || typeof link === "string";
}

function isGroup(value: unknown): value is LinkGroup {
  if (!isRecord(value) || !Array.isArray(value["profiles"]) || !value["profiles"].every(isProfile)) return false;
  if (value["kind"] === "personal") return true;
  return value["kind"] === "organization"
    && typeof value["org_name"] === "string"
    && (value["role"] === "owner" || value["role"] === "admin" || value["role"] === "member");
}

export function isShowLinkConsent(value: unknown): value is ShowLinkConsent {
  if (!isRecord(value) || value["type"] !== "show_link_consent") return false;
  const client = value["client"];
  if (!isRecord(client) || typeof client["client_id"] !== "string" || typeof client["name"] !== "string"
    || typeof client["origin"] !== "string" || typeof client["official"] !== "boolean") return false;
  const requested = value["requested"];
  if (!isRecord(requested) || typeof requested["private"] !== "boolean" || !Array.isArray(requested["required"])) return false;
  return Array.isArray(value["groups"]) && value["groups"].every(isGroup);
}

export function isLinkConsentCommitted(value: unknown): value is LinkConsentCommitted {
  return isRecord(value)
    && value["type"] === "link_consent_committed"
    && typeof value["profile_name"] === "string"
    && typeof value["include_private"] === "boolean"
    && typeof value["resume_token"] === "string" && value["resume_token"] !== "";
}

export type Problem = { readonly code: string; readonly [key: string]: unknown };

export function problemOf(value: unknown): Problem | null {
  return isRecord(value) && typeof value["code"] === "string" ? { ...value, code: value["code"] } : null;
}

/** http(s) の origin だけを「接続元に戻る」に使う。ブラウザが送った値ではなく Emumet の応答の値だけを受ける。 */
export function safeOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** redirect_to / Location は Emumet・Hydra の応答の値だけを受ける。スクリプトを実行できる scheme は拒否する。 */
export function safeRedirectUrl(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  try {
    const url = new URL(value);
    return ["javascript:", "data:", "vbscript:", "file:", "blob:"].includes(url.protocol) ? null : url.toString();
  } catch {
    return null;
  }
}
