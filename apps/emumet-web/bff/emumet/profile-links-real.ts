// ============================================================
// RealProfileLinksClient — Emumet REST (/api/v1/profiles/{profile_nanoid}/links[/{link_id}])
// ワイヤ形式は snake_case、DTO は camelCase。境界で相互変換する。
//
// fail closed:
//   * 契約 (docs/home-links.md "Link management") に反する 2xx 本文 → EmumetInvalidResponseError (成功にしない)
//   * problem+json の code を拒否の種別 (EmumetLinkRejectedError) に写す。code が読めなければ status で判別する
//   * 503・接続失敗・時間切れ → EmumetUnavailableError (一時障害。retryable)
//   * それ以外 (401・500 など) → EmumetApiError
// 失敗したのに成功を返すことはしない。応答本文はクライアントへ出さない。
// ============================================================

import { EmumetApiError } from "./client.ts";
import {
  EmumetLinkRejectedError,
  type ProfileLink,
  type ProfileLinkCollection,
  type ProfileLinkOrgRole,
  type ProfileLinkPermissions,
  type ProfileLinkRejection,
  type ProfileLinkStatus,
  type ProfileLinkUnlinkReason,
  type ProfileLinks,
  type ProfileLinksClient,
  type ProfileLinkViewer,
} from "./profile-links.ts";
import { EmumetInvalidResponseError, EmumetUnavailableError } from "./registration-gate.ts";

export type ProfileLinksTransport = {
  request(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<Response>;
};

/** 接続・応答待ちの上限 (ms)。超えたら一時障害として扱う (Emumet 側の失敗は 503 で返る) */
export const PROFILE_LINKS_TIMEOUT_MS = 10_000;

/**
 * 解除 (DELETE) だけの上限 (ms)。Emumet は解除を確定したあと、Hydra の取り消しを最大 10 秒待ってから応答する
 * (Emumet 7467e9a driver/src/hydra.rs ACCEPT_TIMEOUT)。同じ 10 秒で打ち切ると、解除済みなのに一時障害として見せてしまうため、
 * その待ちと確定までの時間より長くする。
 */
export const PROFILE_LINKS_UNLINK_TIMEOUT_MS = 15_000;

function linksPath(profileId: string, linkId?: string): string {
  const base = `/api/v1/profiles/${encodeURIComponent(profileId)}/links`;
  return linkId === undefined ? base : `${base}/${encodeURIComponent(linkId)}`;
}

// --- problem+json の code → 拒否の種別 ---

const REJECTION_BY_CODE: Record<string, ProfileLinkRejection> = {
  not_permitted: "FORBIDDEN",
  not_found: "NOT_FOUND",
  link_already_unlinked: "LINK_ALREADY_UNLINKED",
  private_not_requested: "PRIVATE_NOT_REQUESTED",
};

const REJECTION_BY_STATUS: Record<number, ProfileLinkRejection> = {
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "LINK_ALREADY_UNLINKED",
  422: "PRIVATE_NOT_REQUESTED",
};

async function problemCode(resp: Response): Promise<{ code: string | null; text: string }> {
  const text = await resp.text();
  try {
    const json = JSON.parse(text) as { code?: unknown };
    return { code: typeof json.code === "string" ? json.code : null, text };
  } catch {
    return { code: null, text };
  }
}

/** 2xx 以外の応答を例外にする。code があれば code を、無ければ status を使う */
async function failure(resp: Response, label: string): Promise<Error> {
  const { code, text } = await problemCode(resp);
  if (code === "temporarily_unavailable" || resp.status === 503) {
    return new EmumetUnavailableError(`Emumet API ${label}: temporarily unavailable (status=${resp.status})`);
  }
  if (code !== null) {
    const byCode = REJECTION_BY_CODE[code];
    if (byCode !== undefined) return new EmumetLinkRejectedError(byCode);
    return new EmumetApiError(resp.status, text);
  }
  const byStatus = REJECTION_BY_STATUS[resp.status];
  return byStatus !== undefined ? new EmumetLinkRejectedError(byStatus) : new EmumetApiError(resp.status, text);
}

// --- ワイヤ型 (snake_case) と検証 ---

type Json = Record<string, unknown>;

function invalid(label: string, detail: string): EmumetInvalidResponseError {
  return new EmumetInvalidResponseError(`Emumet API ${label}: 200 body violates the link management contract: ${detail}`);
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(label: string, obj: Json, key: string): string {
  const value = obj[key];
  if (typeof value !== "string") throw invalid(label, `${key} must be a string`);
  return value;
}

function requireBoolean(label: string, obj: Json, key: string): boolean {
  const value = obj[key];
  if (typeof value !== "boolean") throw invalid(label, `${key} must be a boolean`);
  return value;
}

/** 省略・null は null。文字列以外は契約違反 */
function optionalString(label: string, obj: Json, key: string): string | null {
  const value = obj[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(label, `${key} must be a string or null`);
  return value;
}

const STATUS: Record<string, ProfileLinkStatus> = { active: "ACTIVE", stopped: "STOPPED", unlinked: "UNLINKED" };
const UNLINK_REASON: Record<string, ProfileLinkUnlinkReason> = {
  owner: "OWNER",
  operator: "OPERATOR",
  account_deactivated: "ACCOUNT_DEACTIVATED",
};
const ORG_ROLE: Record<string, ProfileLinkOrgRole> = { owner: "OWNER", admin: "ADMIN", member: "MEMBER" };

function vocabulary<T>(label: string, table: Record<string, T>, key: string, value: string): T {
  const found = Object.hasOwn(table, value) ? table[value] : undefined;
  if (found === undefined) throw invalid(label, `${key} has an unknown value`);
  return found;
}

function toPermissions(label: string, value: unknown): ProfileLinkPermissions {
  if (!isObject(value)) throw invalid(label, "permissions must be an object");
  return {
    sign: requireBoolean(label, value, "sign"),
    receive: requireBoolean(label, value, "receive"),
    receivePrivate: requireBoolean(label, value, "receive_private"),
    collection: requireBoolean(label, value, "collection"),
  };
}

export function toProfileLink(label: string, value: unknown): ProfileLink {
  if (!isObject(value)) throw invalid(label, "a link must be an object");
  const status = vocabulary(label, STATUS, "status", requireString(label, value, "status"));
  const reason = optionalString(label, value, "unlink_reason");
  const unlinkedAt = optionalString(label, value, "unlinked_at");
  const unlinkReason = reason === null ? null : vocabulary(label, UNLINK_REASON, "unlink_reason", reason);
  // 解除済み・停止の行には理由があり、連携中の行には無い (混ぜると画面が誤った状態を描く)
  if ((status === "ACTIVE") !== (unlinkReason === null)) throw invalid(label, "status and unlink_reason are inconsistent");
  return {
    id: requireString(label, value, "id"),
    status,
    unlinkReason,
    clientId: optionalString(label, value, "client_id"),
    serviceName: optionalString(label, value, "service_name"),
    official: requireBoolean(label, value, "official"),
    origin: requireString(label, value, "origin"),
    connectUrl: optionalString(label, value, "connect_url"),
    linkedAt: requireString(label, value, "linked_at"),
    unlinkedAt,
    permissions: toPermissions(label, value["permissions"]),
    privateRequested: requireBoolean(label, value, "private_requested"),
    relinkAvailable: requireBoolean(label, value, "relink_available"),
  };
}

function toViewer(label: string, value: unknown): ProfileLinkViewer {
  if (!isObject(value)) throw invalid(label, "viewer must be an object");
  const role = optionalString(label, value, "org_role");
  const name = optionalString(label, value, "org_name");
  // 組織名は組織の Profile (role がある) のときだけ、空でない文字列で返る。食い違いは契約違反 (画面が誤った組織を描かないため)
  if (role === null && name !== null) throw invalid(label, "org_name must be null when org_role is null");
  if (role !== null && (name === null || name === "")) throw invalid(label, "org_name must be a non-empty string when org_role is set");
  return {
    canManage: requireBoolean(label, value, "can_manage"),
    orgRole: role === null ? null : vocabulary(label, ORG_ROLE, "org_role", role),
    orgName: name,
  };
}

function toCollection(label: string, value: unknown): ProfileLinkCollection | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) throw invalid(label, "collection must be an object or null");
  return { linkId: requireString(label, value, "link_id"), origin: requireString(label, value, "origin") };
}

export function toProfileLinks(label: string, value: unknown): ProfileLinks {
  if (!isObject(value)) throw invalid(label, "body must be an object");
  const items = value["items"];
  if (!Array.isArray(items)) throw invalid(label, "items must be an array");
  return {
    viewer: toViewer(label, value["viewer"]),
    collection: toCollection(label, value["collection"]),
    items: items.map((item) => toProfileLink(label, item)),
  };
}

async function readJson(resp: Response, label: string): Promise<unknown> {
  // 受信の中断 (接続の切断・時間切れ) は一時障害。届いた本文が JSON でないときだけ契約違反にする
  let text: string;
  try {
    text = await resp.text();
  } catch (cause) {
    throw new EmumetUnavailableError(`Emumet API response was interrupted: ${label}`, { cause });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw invalid(label, "body is not valid JSON");
  }
}

export function createRealProfileLinksClient(transport: ProfileLinksTransport): ProfileLinksClient {
  async function send(method: string, path: string, label: string, body?: unknown): Promise<Response> {
    try {
      return await transport.request(method, path, body, method === "DELETE" ? PROFILE_LINKS_UNLINK_TIMEOUT_MS : PROFILE_LINKS_TIMEOUT_MS);
    } catch (cause) {
      throw new EmumetUnavailableError(`Emumet API request failed: ${label}`, { cause });
    }
  }

  return {
    async listProfileLinks(profileId: string): Promise<ProfileLinks> {
      const label = "GET /api/v1/profiles/{profile_nanoid}/links";
      const resp = await send("GET", linksPath(profileId), label);
      if (resp.status !== 200) throw await failure(resp, label);
      return toProfileLinks(label, await readJson(resp, label));
    },

    async setProfileLinkPrivate(profileId: string, linkId: string, enabled: boolean): Promise<ProfileLink> {
      const label = "PATCH /api/v1/profiles/{profile_nanoid}/links/{link_id}";
      const resp = await send("PATCH", linksPath(profileId, linkId), label, { receive_private: enabled });
      if (resp.status !== 200) throw await failure(resp, label);
      return toProfileLink(label, await readJson(resp, label));
    },

    async unlinkProfileLink(profileId: string, linkId: string): Promise<void> {
      const label = "DELETE /api/v1/profiles/{profile_nanoid}/links/{link_id}";
      const resp = await send("DELETE", linksPath(profileId, linkId), label);
      // 204 だけが「この要求で解除した」。他の 2xx は契約違反で、成功として扱わない
      if (resp.status !== 204) {
        if (resp.ok) throw invalid(label, `expected 204, got ${resp.status}`);
        throw await failure(resp, label);
      }
    },
  };
}
