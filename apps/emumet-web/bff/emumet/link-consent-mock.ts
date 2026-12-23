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

const unavailable = (id: string, name: string, username: string): Profile =>
  profile(id, name, username, { selectable: false, reason: "profile_unavailable", mode: null, collection: null, private_initial: null, selection_token: null });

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
  /** 選べない理由が 2 種 (権限なし・利用できません) で 5 件。普通の行で並べる */
  reasons: () => consent([
    personal([profile("a", "turtton", "turtton"), profile("b", "turtton のイラスト", "turtton_art", linkedOther), unavailable("c", "休止中", "turtton_rest")]),
    organization("ShuttlePub Team", "admin", [profile("d", "ShuttlePub", "shuttlepub")]),
    organization("ゲーム同好会", "member", [noPermission("e", "ゲーム同好会", "gameclub")]),
  ]),
  /** 選べない理由が 2 種で 8 件: 畳んだ一覧に理由ごとの件数が出る */
  "reasons-many": () => consent([
    personal([
      profile("a", "turtton", "turtton"), profile("b", "turtton のイラスト", "turtton_art", linkedOther), profile("c", "旧アカウント", "turtton_old", linkedSame),
      profile("d", "ゲーム実況", "turtton_game"), unavailable("e", "休止中", "turtton_rest"),
    ]),
    organization("ShuttlePub Team", "owner", [profile("f", "ShuttlePub", "shuttlepub")]),
    organization("ゲーム同好会", "member", [noPermission("g", "ゲーム同好会", "gameclub"), noPermission("h", "同好会 お知らせ", "gameclub_news")]),
  ]),
  /** 全件選べない (6 件以上。畳んだ一覧だけ) */
  "blocked-many": () => consent([
    personal([unavailable("a", "休止中", "turtton_rest")]),
    organization("ShuttlePub Team", "member", [noPermission("b", "ShuttlePub", "shuttlepub"), noPermission("c", "ShuttlePub 開発ログ", "shuttlepub_dev"), noPermission("d", "ShuttlePub 告知", "shuttlepub_news")]),
    organization("ゲーム同好会", "member", [noPermission("e", "ゲーム同好会", "gameclub"), noPermission("f", "同好会 お知らせ", "gameclub_news")]),
  ]),
  /** 長いサービス名 (表示は折り返し・省略される。Profile は e1 と同じ) */
  "long-name": () => example(E1),
  /** Profile がない */
  empty: () => consent([]),
  /** 全件選べない (個人なし・組織の Member) */
  blocked: () => consent([organization("ShuttlePub Team", "member", [noPermission("a", "ShuttlePub", "shuttlepub"), noPermission("b", "ShuttlePub 開発ログ", "shuttlepub_dev")])]),
};

export type LinkConsentFixture = keyof typeof FIXTURES;

type GetBehavior = "show" | "expired" | "expired-home" | "committed" | "committed-skip" | "invalid-scope" | "forbidden";
type PostBehavior =
  | "success" | "moved" | "stale" | "forbidden" | "unavailable" | "mismatch"
  | "outage" | "outage-once" | "in-progress" | "committed" | "restart" | "restart-home" | "expired"
  | "accept-outage" | "accept-outage-once" | "accept-outage-twice";

const GET_BEHAVIORS: readonly GetBehavior[] = ["show", "expired", "expired-home", "committed", "committed-skip", "invalid-scope", "forbidden"];
const POST_BEHAVIORS: readonly PostBehavior[] = [
  "success", "moved", "stale", "forbidden", "unavailable", "mismatch", "outage", "outage-once", "in-progress", "committed", "restart", "restart-home", "expired",
  "accept-outage", "accept-outage-once", "accept-outage-twice",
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
/** client 名の既定は Rat Town。長い名前の fixture だけ違う (名前は表示にだけ使われ、戻り先は origin で決まる) */
const CLIENT_NAME: Readonly<Record<string, string>> = { "long-name": "Rat Town Community Bulletin Board and Archive Service" };
/** mock の Kratos whoami (identity の traits は email だけ)。Kratos セッション cookie があるときだけ応答する。 */
export const MOCK_ACCOUNT_EMAIL = "turtton@example.com";

export type LinkConsentMock = {
  readonly fetch: FetchFn;
  readonly reset: (scenario?: LinkConsentScenario) => void;
  readonly posts: () => readonly unknown[];
  /** challenge ごとの効果の累積 (契約 E10 の effects): 業務変更のコミット回数と、Hydra への accept の送信回数 (失敗を含む)。 */
  readonly effects: (challenge: string) => { readonly business_commits: number; readonly hydra_accept_puts: number };
};

/** 確定した attempt。committed = success が null (返せる verifier をまだ保存していない)、verified = success あり。 */
type Attempt = {
  readonly id: string;
  readonly submissionId: string | null;
  readonly profileName: string;
  /** 確定時の実効の非公開の設定 (保存値)。include_private の入力ではなく、mode と fixture の保存値から決める */
  readonly includePrivate: boolean;
  readonly mode: string;
  /** この attempt 専用の再開情報 (challenge と attempt に結び付く) */
  readonly resumeToken: string;
  puts: number;
  success: { readonly redirect_to: string; readonly mode: string } | null;
};

/** 提出の記録: 確定前の判定 (judged) か、確定した提出 (judged = null)。本文の digest 付き。 */
type Submission = { readonly digest: string; readonly judged: MockResponse | null };

/** challenge ごとの状態。シナリオの進行 (保持者の変化・一度だけの競合) も challenge に閉じる。 */
type ChallengeState = {
  readonly subject: string;
  readonly submissions: Map<string, Submission>;
  attempt: Attempt | null;
  movedProfileId: string | null;
  decisions: number;
  staleDone: boolean;
  commits: number;
};

const PREMISES: Readonly<Record<string, unknown>> = { e3: E3, e4: E4, e5: E5, e6: E6 };

/** 確定前の判定のうち、同じ提出の再送へ記録どおりに返すもの (許可リスト)。5xx・処理中・consent_committed は記録しない。 */
const RECORDED_CODES: readonly string[] = ["collection_moved", "selection_stale", "not_permitted", "profile_unavailable"];

export function createLinkConsentMock(appOrigin: string): LinkConsentMock {
  const base = appOrigin.replace(/\/$/, "");
  const returnUrl = (mode: string, attemptId: string): string =>
    `${base}/__mock/consent/return?mode=${encodeURIComponent(mode)}&attempt=${encodeURIComponent(attemptId)}`;
  let scenario: Required<Pick<LinkConsentScenario, "fixture" | "get" | "post">> = { fixture: "e1", get: "show", post: "success" };
  let states = new Map<string, ChallengeState>();
  let sequence = 0;
  let received: unknown[] = [];

  const stateOf = (challenge: string, subject: string): ChallengeState => {
    let state = states.get(challenge);
    if (state === undefined) {
      state = { subject, submissions: new Map(), attempt: null, movedProfileId: null, decisions: 0, staleDone: false, commits: 0 };
      states.set(challenge, state);
    }
    return state;
  };

  const data = (state: ChallengeState): ConsentData => {
    const result = (FIXTURES[scenario.fixture] ?? FIXTURES["e1"]!)();
    result.client = { ...result.client, name: CLIENT_NAME[scenario.fixture] ?? "Rat Town", origin: KNOWN_CLIENT_ORIGIN };
    if (state.movedProfileId === null) return result;
    for (const group of result.groups) {
      for (const item of group.profiles) {
        if (item.profile_id === state.movedProfileId) item["collection"] = { holder: "other", host: "https://shuttle-y.example" };
      }
    }
    return result;
  };

  const problem = (status: number, code: string, extra: Json = {}): MockResponse => ({ status, body: { code, ...extra } });

  const selectedProfile = (state: ChallengeState, profileId: unknown): Profile | null => {
    for (const group of data(state).groups) {
      for (const item of group.profiles) if (item.profile_id === profileId) return item;
    }
    return null;
  };

  /** 保存する非公開の設定: c2 の要求がなければ false。skip は保存値のまま (入力は無視)、new と required は本人の選択 (なければ初期値)。 */
  const effectivePrivate = (state: ChallengeState, chosen: Profile, body: Json): boolean => {
    if ((data(state).requested as { private?: boolean }).private === false) return false;
    const stored = (PREMISES[scenario.fixture] as { premise?: { same_client_link?: { permissions?: { receive_private?: boolean } } } } | undefined)
      ?.premise?.same_client_link?.permissions?.receive_private ?? true;
    if (chosen.mode === "skip") return stored;
    if (typeof body["include_private"] === "boolean") return body["include_private"];
    return typeof chosen["private_initial"] === "boolean" ? chosen["private_initial"] : stored;
  };

  const newAttempt = (submissionId: string | null, profileName: string, includePrivate: boolean, mode: string): Attempt => {
    sequence += 1;
    return { id: `att${sequence}`, submissionId, profileName, includePrivate, mode, resumeToken: `mock-resume-${sequence}`, puts: 0, success: null };
  };

  const committedBody = (attempt: Attempt): Json => ({
    type: "link_consent_committed",
    profile_name: attempt.profileName,
    include_private: attempt.includePrivate,
    resume_token: attempt.resumeToken,
  });

  /** 保存した内容での accept (Hydra)。verified なら送らず保存済みの応答を返す。失敗は committed のまま。 */
  const accept = (attempt: Attempt): MockResponse => {
    if (attempt.success !== null) return { status: 200, body: attempt.success };
    attempt.puts += 1;
    const failures = scenario.post === "accept-outage" ? Infinity : scenario.post === "accept-outage-twice" ? 2 : scenario.post === "accept-outage-once" ? 1 : 0;
    if (scenario.post === "restart") return problem(410, "consent_restart_required", { return_origin: KNOWN_CLIENT_ORIGIN });
    if (scenario.post === "restart-home") return problem(410, "consent_restart_required", { return_origin: null });
    if (attempt.puts <= failures) return problem(503, "unavailable");
    attempt.success = { redirect_to: returnUrl(attempt.mode, attempt.id), mode: attempt.mode };
    return { status: 200, body: attempt.success };
  };

  const digestOf = (body: Json): string => JSON.stringify([body["profile_id"], body["selection_token"], body["include_private"] ?? null]);

  const commit = (state: ChallengeState, id: string, body: Json, chosen: Profile): MockResponse => {
    const attempt = newAttempt(id, chosen.display_name, effectivePrivate(state, chosen, body), String(chosen.mode ?? "new"));
    state.attempt = attempt;
    state.commits += 1;
    state.submissions.set(id, { digest: digestOf(body), judged: null });
    return accept(attempt);
  };

  /** 確定前の判定: Hydra に何も送らず、業務変更も書かない。許可リストの結果だけ提出に記録する。 */
  const decide = (state: ChallengeState, id: string, body: Json): MockResponse => {
    state.decisions += 1;
    const chosen = selectedProfile(state, body["profile_id"]);
    const judge = (response: MockResponse): MockResponse => {
      const code = (response.body as { code?: string }).code;
      if (response.status < 500 && code !== undefined && RECORDED_CODES.includes(code)) {
        state.submissions.set(id, { digest: digestOf(body), judged: response });
      }
      return response;
    };
    if (chosen === null) return judge(problem(422, "profile_unavailable"));
    if (!chosen.selectable) return judge(chosen["reason"] === "org_role" ? problem(403, "not_permitted") : problem(422, "profile_unavailable"));
    switch (scenario.post) {
      case "moved":
        if (state.movedProfileId === null) {
          state.movedProfileId = chosen.profile_id;
          return judge(problem(409, "collection_moved", { profile_name: chosen.display_name }));
        }
        return commit(state, id, body, chosen);
      case "stale":
        if (!state.staleDone) {
          state.staleDone = true;
          return judge(problem(409, "selection_stale"));
        }
        return commit(state, id, body, chosen);
      case "forbidden": return judge(problem(403, "not_permitted"));
      case "unavailable": return judge(problem(422, "profile_unavailable"));
      case "mismatch": return problem(422, "submission_mismatch");
      case "outage": return problem(503, "unavailable");
      case "outage-once": return state.decisions === 1 ? problem(503, "unavailable") : commit(state, id, body, chosen);
      case "in-progress": return problem(409, "consent_in_progress");
      case "expired": return problem(410, "consent_expired", { return_origin: KNOWN_CLIENT_ORIGIN });
      case "committed": {
        // 別のタブが先に確定していた状態を作る (この提出は記録しない。確定した attempt への再開だけ)
        const earlier = newAttempt(null, chosen.display_name, effectivePrivate(state, chosen, body), String(chosen.mode ?? "new"));
        state.attempt = earlier;
        state.commits += 1;
        return problem(409, "consent_committed", { profile_name: earlier.profileName, include_private: earlier.includePrivate, resume_token: earlier.resumeToken });
      }
      default: return commit(state, id, body, chosen);
    }
  };

  const getResponse = (state: ChallengeState): MockResponse => {
    if (state.attempt === null && (scenario.get === "committed" || scenario.get === "committed-skip")) {
      // 画面の状態 (確定済み) を用意する: 別のタブが確定した attempt
      const skip = scenario.get === "committed-skip";
      state.attempt = newAttempt(null, skip ? "旧アカウント" : "turtton", true, skip ? "skip" : "new");
      state.commits += 1;
    }
    if (state.attempt !== null) return { status: 200, body: committedBody(state.attempt) };
    switch (scenario.get) {
      case "expired": return problem(410, "consent_expired", { return_origin: KNOWN_CLIENT_ORIGIN });
      case "expired-home": return problem(410, "consent_expired", { return_origin: null });
      case "invalid-scope": return problem(400, "invalid_scope");
      case "forbidden": return problem(403, "not_permitted");
      default: return { status: 200, body: data(state) };
    }
  };

  /** 契約 README の「応答を決める順序 (R1)」。 */
  const postResponse = (subject: string, body: Json): MockResponse => {
    const challenge = typeof body["consent_challenge"] === "string" ? body["consent_challenge"] : "";
    const state = stateOf(challenge, subject);
    // 1. subject が一致しない (確定内容・再開情報を含めない)
    if (state.subject !== subject) return problem(403, "not_permitted");
    // 再開: この challenge の attempt に結び付く token だけ
    if (typeof body["resume_token"] === "string") {
      const attempt = state.attempt;
      return attempt !== null && body["resume_token"] === attempt.resumeToken ? accept(attempt) : problem(403, "not_permitted");
    }
    const id = typeof body["submission_id"] === "string" ? body["submission_id"] : null;
    if (id === null) return problem(400, "invalid_request");
    const seen = state.submissions.get(id);
    if (seen !== undefined) {
      // 2. 記録済みの提出で本文が違う
      if (seen.digest !== digestOf(body)) return problem(422, "submission_mismatch");
      // 3. 確定前の判定は記録どおり (challenge がその後に別の提出で確定していても)。4. 確定した提出の再送は accept の続き
      return seen.judged ?? accept(state.attempt!);
    }
    // 5. 未記録の提出で、challenge が確定済み
    if (state.attempt !== null) return problem(409, "consent_committed", committedBody(state.attempt) as Json);
    // 6. 未確定
    return decide(state, id, body);
  };

  const reply = (response: MockResponse): Response => {
    if (response.location !== undefined) return new Response(null, { status: response.status, headers: { Location: response.location } });
    const contentType = response.status >= 400 ? "application/problem+json" : "application/json";
    return new Response(JSON.stringify(response.body), { status: response.status, headers: { "Content-Type": contentType } });
  };

  const subjectOf = (init: RequestInit | undefined): string => {
    const cookie = new Headers(init?.headers).get("cookie") ?? "";
    return cookie.match(/(?:^|;\s*)ory_kratos_session=([^;]*)/)?.[1] ?? "mock-anonymous";
  };

  const mockFetch: FetchFn = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === "/oauth2/consent" && method === "GET") {
      const subject = subjectOf(init);
      const state = stateOf(url.searchParams.get("consent_challenge") ?? "", subject);
      return reply(state.subject === subject ? getResponse(state) : problem(403, "not_permitted"));
    }
    if (url.pathname === "/sessions/whoami" && method === "GET") {
      const cookie = new Headers(init?.headers).get("cookie") ?? "";
      return cookie.includes("ory_kratos_session=")
        ? new Response(JSON.stringify({ identity: { traits: { email: MOCK_ACCOUNT_EMAIL } } }), { headers: { "Content-Type": "application/json" } })
        : new Response(null, { status: 401 });
    }
    const parsed = typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : {};
    if (url.pathname === "/oauth2/consent/link" && method === "POST") {
      received.push(parsed);
      return reply(postResponse(subjectOf(init), parsed));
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
      states = new Map();
      sequence = 0;
      received = [];
    },
    posts: () => received,
    effects: (challenge) => {
      const state = states.get(challenge);
      return { business_commits: state?.commits ?? 0, hydra_accept_puts: state?.attempt?.puts ?? 0 };
    },
  };
}

export const LINK_CONSENT_MOCK_FIXTURES: readonly string[] = Object.keys(FIXTURES);
