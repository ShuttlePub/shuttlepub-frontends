// ============================================================
// 管理画面 (/admin) の SSR: 初期状態と HTTP の状態 (200・404)
//
// 管理画面は「ADMIN と確かめられた人にだけ存在する」(D125)。SSR は次の 3 つを区別する。
//   - admin の範囲 (isAdminArea): 先頭の segment を decode した値が `admin`
//   - 実在する管理画面 (isAdminPagePath): routeCodec の解釈が管理画面の Route (PureScript の描画と同じ解釈)
//   - Route になる path (isKnownPath): 同じ解釈が成り立つ
// 範囲内 (admin の範囲か実在する管理画面) では呼び出し者 (GET /api/v1/me) を取り、ADMIN で実在する管理画面のときだけ
// 登録ゲートの状態も取って 200 を返す。確かめられなければ (未ログイン・期限切れ・/me の失敗・MODERATOR だけ・gate の 401/403) 404 の NotFound。
// 範囲外では session も Emumet も読まず、Route にならない path だけを 404 にする。
// 管理者と分かったうえで状態の取得だけが一時障害のときは、管理者の枠だけ描画し (gate=null)、状態はクライアントで取り直す。
// secret は扱わない (状態チップと警告帯に要る値だけを渡す)。
// ============================================================

import { EmumetApiError } from "./emumet/client.ts";
import { createRealEmumetClient } from "./emumet/real.ts";
import type { RegistrationGate, RegistrationGateClient } from "./emumet/registration-gate.ts";
import { registrationGateStatus, registrationMinimumMet, type RegistrationGateStatus } from "./registration-gate-status.ts";

/**
 * SSR の上流 (Emumet) への要求 1 件の上限 (ms。本文の読み取りを含む)。viewer と gate は直列なので最大 2 倍で、
 * Bun.serve の idleTimeout の既定 (10 秒) より短い。`registrationGateTimeoutMs` に渡すと、既存の AbortSignal.timeout が
 * 接続・応答待ちと本文の読み取りを終わらせる (別の打ち切りで代えない)
 */
export const ADMIN_SSR_UPSTREAM_TIMEOUT_MS = 3_000;

/** PureScript 側 (App.Admin.Types.Gate) と同じ形 */
export type AdminSsrGate = {
  readonly revision: number;
  readonly status: RegistrationGateStatus;
  readonly minimumMet: boolean;
  readonly adminOpen: boolean;
  readonly overrideActive: boolean;
  readonly enforcementVerified: boolean;
};

export type AdminSsrState = {
  /** 未ログインなら null (PureScript は session を作らない) */
  readonly username: string | null;
  readonly isAdmin: boolean;
  /** 管理 API が 403 を返した (管理者のヒントがあっても管理画面は出さない) */
  readonly forbidden: boolean;
  readonly gate: AdminSsrGate | null;
};

export function toAdminSsrGate(gate: RegistrationGate): AdminSsrGate {
  return {
    revision: gate.revision,
    status: registrationGateStatus(gate),
    minimumMet: registrationMinimumMet(gate.observation),
    adminOpen: gate.adminState === "OPEN",
    overrideActive: gate.override.active,
    enforcementVerified: gate.observation.enforcementVerified,
  };
}

/** SSR 専用の Emumet client。要求 1 件の上限 (ADMIN_SSR_UPSTREAM_TIMEOUT_MS) を viewer と gate の両方に付ける */
export function createAdminSsrClient(baseUrl: string, accessToken: string): RegistrationGateClient {
  return createRealEmumetClient({ baseUrl, registrationGateTimeoutMs: ADMIN_SSR_UPSTREAM_TIMEOUT_MS }, accessToken);
}

/** admin の範囲か: 先頭の segment を decode した値が `admin` (`/administrator`・`/Admin`・`//admin`・`/admin%2Fx` は範囲外) */
export function isAdminArea(pathname: string): boolean {
  const first = pathname.split("/")[1];
  if (first === undefined) return false;
  try {
    return decodeURIComponent(first) === "admin";
  } catch {
    return false;
  }
}

/** 管理者と確かめられなかった状態 (404 の NotFound を描く) */
function notAdmin(username: string | null, forbidden = false): AdminSsrState {
  return { username, isAdmin: false, forbidden, gate: null };
}

/**
 * 呼び出し者 (viewer) の ADMIN を確かめ、loadGate なら登録ゲートの状態も取る。失敗は 404 側 (fail closed) で、null は返さない。
 * viewer の失敗 (401・403・5xx・時間切れ・契約違反) は isAdmin=false。gate の 403 は forbidden、401 は isAdmin=false、
 * ほかの失敗 (一時障害・契約違反) は管理者の枠だけ (gate=null)
 */
export async function loadAdminSsrState(
  client: RegistrationGateClient,
  username: string,
  options: { readonly loadGate: boolean },
): Promise<AdminSsrState> {
  let isAdmin: boolean;
  try {
    isAdmin = (await client.getViewer()).instanceRoles.includes("ADMIN");
  } catch {
    return notAdmin(username);
  }
  if (!isAdmin) return notAdmin(username);
  if (!options.loadGate) return { username, isAdmin: true, forbidden: false, gate: null };
  try {
    return { username, isAdmin: true, forbidden: false, gate: toAdminSsrGate(await client.getRegistrationGate()) };
  } catch (error) {
    if (error instanceof EmumetApiError && error.status === 403) return notAdmin(username, true);
    if (error instanceof EmumetApiError && error.status === 401) return notAdmin(username);
    // 一時障害・契約違反: 管理者としての枠だけ描画し、状態はクライアントで取り直す
    return { username, isAdmin: true, forbidden: false, gate: null };
  }
}

/** 範囲内の SSR が session から得る呼び出し者。client が null は access token の期限切れ (Emumet を呼ばない) */
export type SsrCaller = { readonly username: string; readonly client: RegistrationGateClient | null };

export type SsrHandlerDeps = {
  /** dist/server.js の renderPage (path・クエリを含む, 管理画面の初期状態の JSON か空文字) */
  readonly renderPage: (path: string, adminState: string) => string;
  /** 実在する管理画面の path か (Server.purs の isAdminPagePath) */
  readonly isAdminPagePath: (path: string) => boolean;
  /** Route になる path か (Server.purs の isKnownPath) */
  readonly isKnownPath: (path: string) => boolean;
  /** session から呼び出し者を得る。未ログイン・世代違いは null。範囲外では呼ばない */
  readonly caller: (req: Request) => Promise<SsrCaller | null> | SsrCaller | null;
};

const HTML_TYPE = "text/html; charset=utf-8";

/**
 * SSR の応答 (index.ts の serveSSR)。状態は routeCodec の解釈 (isAdminPagePath・isKnownPath) だけで決める (TS に path の一覧を持たない)。
 *   - 範囲内: 200 は「実在する管理画面で ADMIN と確かめられた」ときだけ。ほかは 404。Cache-Control: no-store
 *   - 範囲外: session・Emumet を読まない。Route になる path は 200、ならない path は 404。Cache-Control は付けない
 */
export function createSsrHandler(deps: SsrHandlerDeps): (req: Request, url: URL) => Promise<Response> {
  return async (req, url) => {
    const path = url.pathname + url.search;
    const adminPage = deps.isAdminPagePath(path);
    if (!adminPage && !isAdminArea(url.pathname)) {
      const status = deps.isKnownPath(path) ? 200 : 404;
      return new Response(deps.renderPage(path, ""), { status, headers: { "Content-Type": HTML_TYPE } });
    }
    const caller = await deps.caller(req);
    const state: AdminSsrState =
      caller === null
        ? notAdmin(null)
        : caller.client === null
          ? notAdmin(caller.username)
          : await loadAdminSsrState(caller.client, caller.username, { loadGate: adminPage });
    return new Response(deps.renderPage(path, JSON.stringify(state)), {
      status: adminPage && state.isAdmin ? 200 : 404,
      headers: { "Content-Type": HTML_TYPE, "Cache-Control": "no-store" },
    });
  };
}
