// ============================================================
// 連携同意 (フロー A) の mock Emumet (mock 専用)。契約 link-consent-api の例 (E1〜E10) と、画面の主要状態用の fixture から
// Emumet の `GET /oauth2/consent` と `POST /oauth2/consent/link` の応答を作る。BFF (packages/auth-bun) には in-process の fetch として渡すので、
// ネットワークも本物の Emumet・Hydra も使わない。mock 専用の `POST /__mock/consent/scenario` で fixture と POST の振る舞いを選ぶ。
// 実 Emumet 接続 (USE_MOCK=false) では使われない (D5・D10: 通常の同意 show_consent は mock では無効のまま)。
// ============================================================

import type { FetchFn } from "@shuttlepub/auth-bun";
import E1 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E1.json";
import E2 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E2.json";
import E3 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E3.json";
import E4 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E4.json";
import E5 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E5.json";
import E6 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E6.json";
import E7 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E7.json";
import E8 from "../../../../packages/auth-bun/contract/link-consent-api/examples/E8.json";

type Json = Record<string, unknown>;
type Profile = Json & { profile_id: string; display_name: string; mode: string | null; selectable: boolean };
type Group = Json & { profiles: Profile[] };
type ConsentData = Json & { groups: Group[]; client: Json; requested: Json };

type MockResponse = { readonly status: number; readonly body: unknown; readonly location?: string };

const example = (value: unknown): ConsentData => structuredClone((value as { get: { body: ConsentData } }).get.body);

function profile(id: string, name: string, username: string, overrides: Json = {}): Profile {
  return {
    profile_id: `p_${id}`,
    display_name: name,
    username,
    icon_url: null,
    selectable: true,
    reason: null,
    mode: "new",
    same_client_link_id: null,
    collection: { holder: "none" },
    private_initial: true,
    selection_token: `st_${id}`,
    ...overrides,
  } as Profile;
}

const linkedOther = { collection: { holder: "other", host: "https://mix.shuttle.example" } };
const linkedSame = { mode: "skip", same_client_link_id: "lnk_same", collection: { holder: "same_client" }, private_initial: null };
const noPermission = (id: string, name: string, username: string): Profile =>
  profile(id, name, username, { selectable: false, reason: "org_role", mode: null, collection: null, private_initial: null, selection_token: null });

function consent(groups: Json[], overrides: { readonly official?: boolean; readonly private?: boolean } = {}): ConsentData {
  const base = example(E1);
  return {
    ...base,
    client: { ...base.client, name: "Rat Town", origin: "https://rat.town", official: overrides.official ?? false },
    requested: { ...base.requested, private: overrides.private ?? true },
    groups: groups as Group[],
  };
}

const personal = (profiles: Profile[]): Json => ({ kind: "personal", profiles });
const organization = (name: string, role: string, profiles: Profile[]): Json => ({ kind: "organization", org_name: name, role, profiles });

const FIXTURES: Readonly<Record<string, () => ConsentData>> = {
  e1: () => example(E1),
  e2: () => example(E2),
  e3: () => example(E3),
  e4: () => example(E4),
  e5: () => example(E5),
  e6: () => example(E6),
  e7: () => example(E7),
  e8: () => example(E8),
  /** 公式の client (印はタップで「公式」) */
  official: () => consent([personal([profile("a", "turtton", "turtton"), profile("b", "turtton のイラスト", "turtton_art", linkedOther)])], { official: true }),
  /** c2 を要求しない client (非公開トグルなし) */
  "no-private": () => consent([personal([profile("a", "turtton", "turtton")])], { private: false }),
  /** 5 件以下: 選べない理由つきで並べる */
  five: () => consent([
    personal([profile("a", "turtton", "turtton"), profile("b", "turtton のイラスト", "turtton_art", linkedOther), profile("c", "旧アカウント", "turtton_old", linkedSame)]),
    organization("ShuttlePub Team", "admin", [profile("d", "ShuttlePub", "shuttlepub")]),
    organization("ゲーム同好会", "member", [noPermission("e", "ゲーム同好会", "gameclub")]),
  ]),
  /** 6 件以上: 選べない Profile を畳む */
  many: () => consent([
    personal([
      profile("a", "turtton", "turtton"), profile("b", "turtton のイラスト", "turtton_art", linkedOther), profile("c", "旧アカウント", "turtton_old", linkedSame),
      profile("d", "お知らせ bot", "turtton_bot"), profile("e", "ゲーム実況", "turtton_game"),
    ]),
    organization("ShuttlePub Team", "owner", [profile("f", "ShuttlePub", "shuttlepub")]),
    organization("ゲーム同好会", "member", [noPermission("g", "ゲーム同好会", "gameclub"), noPermission("h", "同好会 お知らせ", "gameclub_news")]),
  ]),
  /** 組織の Profile を選ぶ (確認に組織の行) */
  org: () => consent([
    personal([profile("a", "turtton", "turtton")]),
    organization("ShuttlePub Team", "admin", [profile("d", "ShuttlePub", "shuttlepub")]),
  ]),
  /** Profile がない */
  empty: () => consent([]),
  /** 全件選べない (個人なし・組織の Member) */
  blocked: () => consent([organization("ShuttlePub Team", "member", [noPermission("a", "ShuttlePub", "shuttlepub"), noPermission("b", "ShuttlePub 開発ログ", "shuttlepub_dev")])]),
};

export type LinkConsentFixture = keyof typeof FIXTURES;

type GetBehavior = "show" | "expired" | "expired-home" | "committed" | "committed-skip" | "invalid-scope" | "forbidden";
type PostBehavior =
  | "success" | "moved" | "stale" | "forbidden" | "unavailable" | "mismatch"
  | "outage" | "outage-once" | "in-progress" | "committed" | "restart" | "expired";

const GET_BEHAVIORS: readonly GetBehavior[] = ["show", "expired", "expired-home", "committed", "committed-skip", "invalid-scope", "forbidden"];
const POST_BEHAVIORS: readonly PostBehavior[] = [
  "success", "moved", "stale", "forbidden", "unavailable", "mismatch", "outage", "outage-once", "in-progress", "committed", "restart", "expired",
];

export type LinkConsentScenario = {
  readonly fixture?: string;
  readonly get?: string;
  readonly post?: string;
};

export function isLinkConsentScenario(value: unknown): value is LinkConsentScenario {
  if (typeof value !== "object" || value === null) return false;
  const { fixture, get, post } = value as LinkConsentScenario;
  return (fixture === undefined || (typeof fixture === "string" && fixture in FIXTURES))
    && (get === undefined || GET_BEHAVIORS.includes(get as GetBehavior))
    && (post === undefined || POST_BEHAVIORS.includes(post as PostBehavior));
}

const KNOWN_CLIENT_ORIGIN = "https://rat.town";
/** mock の Kratos whoami (identity の traits は email だけ)。Kratos セッション cookie があるときだけ応答する。 */
export const MOCK_ACCOUNT_EMAIL = "turtton@example.com";
const RESUME_TOKEN = "mock-resume-token";

export type LinkConsentMock = {
  readonly fetch: FetchFn;
  readonly reset: (scenario?: LinkConsentScenario) => void;
  readonly posts: () => readonly unknown[];
};

export function createLinkConsentMock(appOrigin: string): LinkConsentMock {
  const base = appOrigin.replace(/\/$/, "");
  const returnUrl = (mode: string): string => `${base}/__mock/consent/return?mode=${encodeURIComponent(mode)}`;
  let scenario: Required<Pick<LinkConsentScenario, "fixture" | "get" | "post">> = { fixture: "e1", get: "show", post: "success" };
  let movedProfileId: string | null = null;
  let postCount = 0;
  let received: unknown[] = [];

  const data = (): ConsentData => {
    const result = (FIXTURES[scenario.fixture] ?? FIXTURES["e1"]!)();
    result.client = { ...result.client, name: "Rat Town", origin: KNOWN_CLIENT_ORIGIN };
    if (movedProfileId === null) return result;
    for (const group of result.groups) {
      for (const item of group.profiles) {
        if (item.profile_id === movedProfileId) item["collection"] = { holder: "other", host: "https://shuttle-y.example" };
      }
    }
    return result;
  };

  const problem = (status: number, code: string, extra: Json = {}): MockResponse => ({ status, body: { code, ...extra } });

  const getResponse = (): MockResponse => {
    switch (scenario.get) {
      case "expired": return problem(410, "consent_expired", { return_origin: KNOWN_CLIENT_ORIGIN });
      case "expired-home": return problem(410, "consent_expired", { return_origin: null });
      case "committed": return { status: 200, body: { type: "link_consent_committed", profile_name: "turtton", include_private: true, resume_token: RESUME_TOKEN } };
      case "committed-skip": return { status: 200, body: { type: "link_consent_committed", profile_name: "旧アカウント", include_private: true, resume_token: RESUME_TOKEN } };
      case "invalid-scope": return problem(400, "invalid_scope");
      case "forbidden": return problem(403, "not_permitted");
      default: return { status: 200, body: data() };
    }
  };

  const selectedProfile = (profileId: unknown): Profile | null => {
    for (const group of data().groups) {
      for (const item of group.profiles) if (item.profile_id === profileId) return item;
    }
    return null;
  };

  /** 契約 E10(b): 提出 ID ごとに、確定前の判定・成功の結果を保持する (本文の digest 付き)。同じ提出の再送には、判定し直さず同じ結果を返す。 */
  type Submission = { readonly digest: string; readonly result: MockResponse };
  let submissions = new Map<string, Submission>();
  let committed: { readonly profileName: string } | null = null;
  let staleDone = false;

  const digestOf = (body: Json): string =>
    JSON.stringify([body["profile_id"], body["selection_token"], body["include_private"] ?? null]);

  /** 保持する結果: 確定前の判定 (409 の 2 つ・403・422) と成功。5xx・処理中は保持しない (再送のたびに判定する)。 */
  const recordable = (response: MockResponse): boolean =>
    response.status === 200
    || (response.status < 500 && !(response.body as { code?: string }).code?.startsWith("consent_in_progress")
      && (response.body as { code?: string }).code !== "consent_committed");

  const postResponse = (body: Json): MockResponse => {
    const id = typeof body["submission_id"] === "string" ? body["submission_id"] : null;
    if (id === null) return decide(body);
    const seen = submissions.get(id);
    if (seen !== undefined) return seen.digest === digestOf(body) ? seen.result : problem(422, "submission_mismatch");
    // 確定済みの challenge への、未記録の別の提出 (R1 の順 5)
    if (committed !== null) return problem(409, "consent_committed", { profile_name: committed.profileName, include_private: true, resume_token: RESUME_TOKEN });
    const result = decide(body);
    if (recordable(result)) submissions.set(id, { digest: digestOf(body), result });
    if (result.status === 200) committed = { profileName: selectedProfile(body["profile_id"])?.display_name ?? "turtton" };
    return result;
  };

  const decide = (body: Json): MockResponse => {
    postCount += 1;
    const chosen = selectedProfile(body["profile_id"]);
    const name = chosen?.display_name ?? "turtton";
    const success = (mode: unknown): MockResponse => ({ status: 200, body: { redirect_to: returnUrl(String(mode ?? "new")), mode: mode ?? "new" } });
    if (typeof body["resume_token"] === "string") {
      if (body["resume_token"] !== RESUME_TOKEN) return problem(403, "not_permitted");
      return success(scenario.get === "committed-skip" ? "skip" : "new");
    }
    switch (scenario.post) {
      case "moved":
        if (movedProfileId === null && chosen !== null) {
          movedProfileId = chosen.profile_id;
          return problem(409, "collection_moved", { profile_name: name });
        }
        return success(chosen?.mode);
      case "stale":
        if (!staleDone) {
          staleDone = true;
          return problem(409, "selection_stale");
        }
        return success(chosen?.mode);
      case "forbidden": return problem(403, "not_permitted");
      case "unavailable": return problem(422, "profile_unavailable");
      case "mismatch": return problem(422, "submission_mismatch");
      case "outage": return problem(503, "unavailable");
      case "outage-once": return postCount === 1 ? problem(503, "unavailable") : success(chosen?.mode);
      case "in-progress": return problem(409, "consent_in_progress");
      case "committed": return problem(409, "consent_committed", { profile_name: name, include_private: true, resume_token: RESUME_TOKEN });
      case "restart": return problem(410, "consent_restart_required", { return_origin: KNOWN_CLIENT_ORIGIN });
      case "expired": return problem(410, "consent_expired", { return_origin: KNOWN_CLIENT_ORIGIN });
      default: return success(chosen?.mode);
    }
  };

  const reply = (response: MockResponse): Response => {
    if (response.location !== undefined) return new Response(null, { status: response.status, headers: { Location: response.location } });
    const contentType = response.status >= 400 ? "application/problem+json" : "application/json";
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { "Content-Type": contentType } });
  };

  const mockFetch: FetchFn = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === "/oauth2/consent" && method === "GET") return reply(getResponse());
    if (url.pathname === "/sessions/whoami" && method === "GET") {
      const cookie = new Headers(init?.headers).get("cookie") ?? "";
      return cookie.includes("ory_kratos_session=")
        ? new Response(JSON.stringify({ identity: { traits: { email: MOCK_ACCOUNT_EMAIL } } }), { headers: { "Content-Type": "application/json" } })
        : new Response(null, { status: 401 });
    }
    const parsed = typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : {};
    if (url.pathname === "/oauth2/consent/link" && method === "POST") {
      received.push(parsed);
      return reply(postResponse(parsed));
    }
    if (url.pathname === "/oauth2/consent" && method === "POST" && parsed["accept"] === false) {
      return reply({ status: 302, body: null, location: `${base}/__mock/consent/return?error=access_denied` });
    }
    return new Response(null, { status: 404 });
  };

  return {
    fetch: mockFetch,
    reset(next = {}) {
      scenario = { fixture: next.fixture ?? "e1", get: next.get ?? "show", post: next.post ?? "success" };
      movedProfileId = null;
      postCount = 0;
      submissions = new Map();
      committed = null;
      staleDone = false;
      received = [];
    },
    posts: () => received,
  };
}

export const LINK_CONSENT_MOCK_FIXTURES: readonly string[] = Object.keys(FIXTURES);
