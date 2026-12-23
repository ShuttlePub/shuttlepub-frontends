import { describe, expect, test } from "bun:test";
import { createConsentHandler, type FetchFn } from "@shuttlepub/auth-bun";
import { TRANSLATIONS, formatText, placeText } from "@shuttlepub/auth-core";
import { LINK_CONSENT_MOCK_FIXTURES, MOCK_ACCOUNT_EMAIL, createLinkConsentMock, isLinkConsentScenario } from "./link-consent-mock.ts";

const APP = "http://emumet.test";
const T = TRANSLATIONS.ja.linkConsent;

function setup(scenario: Parameters<ReturnType<typeof createLinkConsentMock>["reset"]>[0]) {
  const mock = createLinkConsentMock(APP);
  mock.reset(scenario);
  let sequence = 0;
  const handler = createConsentHandler({
    emumetApiUrl: "http://unused.test",
    appOrigin: APP,
    linkConsent: true,
    fetch: mock.fetch,
    autoReturnDelayMs: null,
    newSubmissionId: () => `mocksubmission${String(++sequence).padStart(6, "0")}`,
    kratosPublicUrl: "http://kratos.test",
    instanceHost: "emumet.example",
  });
  return { mock, handler };
}

const banner = (name: string): string => T.movedBanner.replace("{name}", name);
/** `{place}` を含む文言は整形してから期待値にする (テンプレートのまま toContain に渡さない)。 */
const withPlace = (template: string, name: string | null): string => formatText(template, { place: placeText("ja", name) });
const LONG_NAME = "Rat Town Community Bulletin Board and Archive Service";

const get = (handler: (request: Request) => Promise<Response>, challenge = "mock-challenge") =>
  handler(new Request(`${APP}/oauth2/consent?consent_challenge=${challenge}`, { headers: { cookie: "ory_kratos_session=mock-session" } }));

function formFrom(html: string, decision = "allow", pick?: string, index = 0): URLSearchParams {
  const form = new URLSearchParams();
  const first = [...html.matchAll(/<form\b[\s\S]*?<\/form>/g)][index]?.[0] ?? "";
  for (const input of first.matchAll(/<input\b[^>]*>/g)) {
    const tag = input[0];
    const name = tag.match(/name="([^"]*)"/)?.[1] ?? "";
    const value = (tag.match(/value="([^"]*)"/)?.[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    if (tag.includes('type="hidden"')) form.set(name, value);
    if (tag.includes('type="checkbox"') && tag.includes("checked")) form.set(name, value);
    if (tag.includes('type="radio"') && !tag.includes("disabled") && (pick === undefined ? tag.includes("checked") : value === pick)) form.set(name, value);
  }
  form.set("decision", decision);
  return form;
}

const submit = (handler: (request: Request) => Promise<Response>, form: URLSearchParams, session = "mock-session") =>
  handler(new Request(`${APP}/oauth2/consent/link`, { method: "POST", headers: { origin: APP, cookie: `ory_kratos_session=${session}` }, body: form }));

describe("連携同意の mock (LW-06)", () => {
  test("登録した fixture はすべて描画できる (契約の例 E1〜E8 を含む)", async () => {
    expect(LINK_CONSENT_MOCK_FIXTURES).toEqual(expect.arrayContaining(["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "official", "five", "many", "org", "empty", "blocked", "no-private", "reasons", "reasons-many", "blocked-many", "long-name"]));
    for (const fixture of LINK_CONSENT_MOCK_FIXTURES) {
      const { handler } = setup({ fixture });
      const response = await get(handler);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('data-step="s1"');
    }
  });

  test("scenario の検査: 未知の fixture・振る舞いは拒否する", () => {
    expect(isLinkConsentScenario({ fixture: "e1", post: "moved" })).toBe(true);
    expect(isLinkConsentScenario({})).toBe(true);
    expect(isLinkConsentScenario({ fixture: "unknown" })).toBe(false);
    expect(isLinkConsentScenario({ post: "unknown" })).toBe(false);
    expect(isLinkConsentScenario({ get: "unknown" })).toBe(false);
    expect(isLinkConsentScenario(null)).toBe(false);
  });

  test("成功: 選んだ Profile の mode で結果画面 (E3 は skip の成功)。自動では戻さない", async () => {
    const e1 = setup({ fixture: "e1" });
    const done = await (await submit(e1.handler, formFrom(await (await get(e1.handler)).text()))).text();
    expect(done).toContain(T.okTitle);
    expect(done).toContain(`${APP}/__mock/consent/return?mode=new`);
    expect(done).not.toContain('data-auto-return="');
    const e3 = setup({ fixture: "e3" });
    const skip = await (await submit(e3.handler, formFrom(await (await get(e3.handler)).text()))).text();
    expect(skip).toContain(T.okSkipTitle);
    expect(e3.mock.posts()).toEqual([{ consent_challenge: "mock-challenge", submission_id: expect.any(String), profile_id: "p_E3", selection_token: "st_E3", include_private: false }]);
  });

  test("moved: 1 回目は collection_moved、取り直した一覧は保持者が変わり未選択・帯つき。選び直すと成功", async () => {
    const { handler } = setup({ fixture: "e1", post: "moved" });
    const first = formFrom(await (await get(handler)).text());
    const afterConflict = await (await submit(handler, first)).text();
    expect(afterConflict).toContain("Alice");
    expect(afterConflict).toContain(banner("Alice"));
    expect(afterConflict).toContain("shuttle-y.example");
    expect(afterConflict).not.toMatch(/<input type="radio"[^>]*checked/);
    const retry = await (await submit(handler, formFrom(afterConflict, "allow", "p_E1"))).text();
    expect(retry).toContain(T.okTitle);
  });

  test("E10(b): 提出 A の 409 を失った再送は元の 409 のまま。選び直した提出 B が成功した後に A を再送しても、元の 409 で成功にならない", async () => {
    const { mock, handler } = setup({ fixture: "e1", post: "moved" });
    const a = formFrom(await (await get(handler)).text());
    const afterA = await (await submit(handler, a)).text();
    expect(afterA).toContain(banner("Alice"));
    // A の応答を失って同じ提出 (同じ ID・同じ本文) を再送しても、保持者が変わった後でも判定し直さず、元の 409
    const resendA = await (await submit(handler, a)).text();
    expect(resendA).toContain(banner("Alice"));
    expect(resendA).not.toContain(T.okTitle);
    // 一覧を取り直した画面 (新しい提出 ID) で選び直した提出 B は成功する
    const b = formFrom(afterA, "allow", "p_E1");
    expect(b.get("submission_id")).not.toBe(a.get("submission_id"));
    expect(await (await submit(handler, b)).text()).toContain(T.okTitle);
    // B の確定後に A の元の POST を再送しても、mock の API は元の 409 (下の直接試験)。BFF は同じ challenge を取り直し、
    // 確定済みなので「確定済み」の画面になる (選び直しの画面にも成功にも戻らず、競合の帯も出ない)
    const lateA = await (await submit(handler, a)).text();
    expect(lateA).toContain(T.committedTitle);
    expect(lateA).not.toContain(banner("Alice"));
    expect(lateA).not.toContain(T.okTitle);
    expect(lateA).not.toContain(T.chooseTitle);
    expect(await (await submit(handler, b)).text()).toContain(T.okTitle);
    // 確定済みの challenge への、未記録の別の提出は consent_committed (再開だけ)
    const fresh = formFrom(afterA, "allow", "p_E1");
    fresh.set("submission_id", "freshsubmission0000000000000001");
    expect(await (await submit(handler, fresh)).text()).toContain(T.committedTitle);
    expect(mock.effects("mock-challenge")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
  });

  test("同じ提出 ID に違う本文は 422 submission_mismatch (BFF の不具合として失敗の画面)", async () => {
    const { handler } = setup({ fixture: "five" });
    const first = formFrom(await (await get(handler)).text());
    expect(await (await submit(handler, first)).text()).toContain(T.okTitle);
    const other = new URLSearchParams(first);
    other.set("profile_id", "p_b");
    other.set("selection_token:p_b", "st_b");
    const errors = console.error;
    console.error = () => {};
    try {
      expect(await (await submit(handler, other)).text()).toContain(T.failTitle);
    } finally {
      console.error = errors;
    }
  });

  test("selection_stale (E10 e): 帯なしで選び直しに戻り、同じ提出の再送も元の stale。選び直した提出は成功", async () => {
    const { handler } = setup({ fixture: "e1", post: "stale" });
    const a = formFrom(await (await get(handler)).text());
    const afterA = await (await submit(handler, a)).text();
    expect(afterA).toContain(T.chooseTitle);
    expect(afterA).not.toContain('role="alert"');
    expect(await (await submit(handler, a)).text()).not.toContain(T.okTitle);
    expect(await (await submit(handler, formFrom(afterA))).text()).toContain(T.okTitle);
  });

  test("期限切れ (origin あり/ホームだけ)・失敗・再試行・確定済み・再同意不能の各状態", async () => {
    const withOrigin = await (await get(setup({ get: "expired" }).handler)).text();
    expect(withOrigin).toContain(T.expiredTitle);
    expect(withOrigin).toContain('href="https://rat.town"');
    const homeOnly = await (await get(setup({ get: "expired-home" }).handler)).text();
    expect(homeOnly).not.toContain('<span class="bl">');
    expect(homeOnly).toContain(`>${T.homeShort}</a>`);
    expect(await (await get(setup({ get: "invalid-scope" }).handler)).text()).toContain(T.failTitle);
    const outage = setup({ post: "outage" });
    expect(await (await submit(outage.handler, formFrom(await (await get(outage.handler)).text()))).text()).toContain(T.outageBanner);
    const committedGet = await (await get(setup({ get: "committed" }).handler)).text();
    expect(committedGet).toContain(T.committedTitle);
    const restart = setup({ post: "restart" });
    expect(await (await submit(restart.handler, formFrom(await (await get(restart.handler)).text()))).text()).toContain(withPlace(T.restartTitle, "Rat Town"));
    const forbidden = setup({ post: "forbidden" });
    expect(await (await submit(forbidden.handler, formFrom(await (await get(forbidden.handler)).text()))).text()).toContain(T.failTitle);
  });

  test("committed: 409 consent_committed → resume_token で成功。skip の Profile では skip の成功", async () => {
    const { handler } = setup({ fixture: "e1", post: "committed" });
    const card = await (await submit(handler, formFrom(await (await get(handler)).text()))).text();
    expect(card).toContain(T.committedTitle);
    expect(await (await submit(handler, formFrom(card))).text()).toContain(T.okTitle);
    const skip = setup({ get: "committed-skip" });
    const skipCard = await (await get(skip.handler)).text();
    expect(await (await submit(skip.handler, formFrom(skipCard))).text()).toContain(T.okSkipTitle);
  });

  test("v7 の照合: acct は @username@<公開ホスト>、ナビと現在のアカウント行は mock の whoami の email、障害は一覧に帯と再試行が同居", async () => {
    const { handler } = setup({ fixture: "e1", post: "outage-once" });
    const page = await (await get(handler)).text();
    expect(page).toContain("@alice@emumet.example");
    expect(page).toContain(MOCK_ACCOUNT_EMAIL);
    const outage = await (await submit(handler, formFrom(page))).text();
    expect(outage).toContain(T.outageBanner);
    expect(outage).toContain(T.chooseTitle);
    expect(outage).toContain("@alice@emumet.example");
    const done = await (await submit(handler, formFrom(outage, "allow", undefined, 1))).text();
    expect(done).toContain(T.okTitle);
  });

  test("キャンセル: 拒否の画面", async () => {
    const { handler } = setup({ fixture: "e1" });
    const page = await (await submit(handler, formFrom(await (await get(handler)).text(), "deny"))).text();
    expect(page).toContain(T.denyTitle);
    expect(page).toContain("error=access_denied");
  });
});

// ---- mock の状態は challenge ごと。確定した内容と成功応答は GET・再送・再開で変わらない (R3) ----

const API = "http://unused.test";
const SESSION = "mock-session";

function direct(mock: ReturnType<typeof createLinkConsentMock>, session = SESSION) {
  const headers = { cookie: `ory_kratos_session=${session}` };
  return {
    get: async (challenge: string) => {
      const response = await mock.fetch(`${API}/oauth2/consent?consent_challenge=${challenge}`, { headers });
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    },
    post: async (body: Record<string, unknown>) => {
      const response = await mock.fetch(`${API}/oauth2/consent/link`, { method: "POST", headers, body: JSON.stringify(body) });
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    },
  };
}

const firstProfile = (body: Record<string, any>): { profile_id: string; selection_token: string; mode: string } => body["groups"][0].profiles[0];

const select = (challenge: string, submission: string, profile: { profile_id: string; selection_token: string }, extra: Record<string, unknown> = {}) => ({
  consent_challenge: challenge,
  submission_id: submission,
  profile_id: profile.profile_id,
  selection_token: profile.selection_token,
  ...extra,
});

describe("mock の確定状態は challenge と確定時の応答に結び付く (R3)", () => {
  for (const [fixture, mode, committedTitle] of [["e1", "new", T.okTitle], ["e4", "required", T.okTitle], ["e3", "skip", T.okSkipTitle]] as const) {
    test(`${fixture} (${mode}): 成功の後に同じ challenge を開き直すと確定済み。再開・再送・別の提出のどれでも確定時の mode と redirect_to のまま`, async () => {
      const { mock, handler } = setup({ fixture });
      const api = direct(mock);
      const opened = await api.get("ch-1");
      const profile = firstProfile(opened.body);
      const first = await api.post(select("ch-1", "sub-1", profile, { include_private: true }));
      expect(first.status).toBe(200);
      expect(first.body["mode"]).toBe(mode);
      // 開き直し: 選択画面ではなく確定済み (GET)
      const again = await api.get("ch-1");
      expect(again.body["type"]).toBe("link_consent_committed");
      expect(again.body["resume_token"]).toEqual(expect.any(String));
      // 再開・同じ提出の再送は、保存した成功をそのまま (mode を作り直さない)
      expect((await api.post({ consent_challenge: "ch-1", resume_token: again.body["resume_token"] }))).toEqual(first);
      expect(await api.post(select("ch-1", "sub-1", profile, { include_private: true }))).toEqual(first);
      // 別の提出は 409 consent_committed。その再開情報でも同じ成功
      const other = await api.post(select("ch-1", "sub-other", profile));
      expect(other.status).toBe(409);
      expect(other.body["code"]).toBe("consent_committed");
      expect(await api.post({ consent_challenge: "ch-1", resume_token: other.body["resume_token"] })).toEqual(first);
      expect(mock.effects("ch-1")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
      // BFF の画面でも、開き直しは確定済み・再開は確定時の mode の成功
      const page = await (await get(handler, "ch-1")).text();
      expect(page).toContain(T.committedTitle);
      expect(page).not.toContain(T.chooseTitle);
      expect(await (await submit(handler, formFrom(page))).text()).toContain(committedTitle);
    });
  }

  test("E6: 非公開の保存値はオフのまま (include_private=true が来ても無視)。E3 は保存値のオン", async () => {
    for (const [fixture, saved] of [["e6", false], ["e3", true]] as const) {
      const mock = createLinkConsentMock(APP);
      mock.reset({ fixture });
      const api = direct(mock);
      const profile = firstProfile((await api.get("ch")).body);
      expect((await api.post(select("ch", "s1", profile, { include_private: true }))).status).toBe(200);
      expect((await api.get("ch")).body["include_private"]).toBe(saved);
      expect((await api.post(select("ch", "s2", profile, { include_private: !saved }))).body["include_private"]).toBe(saved);
    }
  });

  test("非公開の保存値: new は本人の選択 (オフにできる)、required は選択がなければ初期値、c2 の要求がなければオフ", async () => {
    const cases: readonly [string, Record<string, unknown>, boolean][] = [
      ["e1", { include_private: false }, false],
      ["e1", { include_private: true }, true],
      ["e5", {}, false],
      ["e5", { include_private: true }, true],
      ["no-private", { include_private: true }, false],
    ];
    for (const [fixture, extra, saved] of cases) {
      const mock = createLinkConsentMock(APP);
      mock.reset({ fixture });
      const api = direct(mock);
      const profile = firstProfile((await api.get("ch")).body);
      expect((await api.post(select("ch", "s1", profile, extra))).status).toBe(200);
      expect((await api.get("ch")).body["include_private"]).toBe(saved);
    }
  });

  test("別の challenge には波及しない: 確定・保持者の移動・一度だけの競合・提出履歴は challenge ごと", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e1", post: "moved" });
    const api = direct(mock);
    const initial = await api.get("ch-a");
    const profile = firstProfile(initial.body);
    const initialCollection = (profile as Record<string, any>)["collection"];
    await api.get("ch-b");
    // A は競合 (保持者が Y に移る)。B の一覧はまだ元の保持者
    expect((await api.post(select("ch-a", "same-id", profile))).body["code"]).toBe("collection_moved");
    expect((firstProfile((await api.get("ch-a")).body) as Record<string, any>)["collection"]).toEqual({ holder: "other", host: "https://shuttle-y.example" });
    expect((firstProfile((await api.get("ch-b")).body) as Record<string, any>)["collection"]).toEqual(initialCollection);
    // B は同じ提出 ID でも A の履歴を引き継がず、自分の競合を 1 回経験する
    expect((await api.post(select("ch-b", "same-id", profile))).body["code"]).toBe("collection_moved");
    // A を選び直して確定。B は未確定のまま (GET は一覧、別の提出は 409 consent_committed にならない)
    expect((await api.post(select("ch-a", "new-a", firstProfile((await api.get("ch-a")).body)))).status).toBe(200);
    expect((await api.get("ch-a")).body["type"]).toBe("link_consent_committed");
    expect((await api.get("ch-b")).body["type"]).toBe("show_link_consent");
    expect(mock.effects("ch-a")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
    expect(mock.effects("ch-b")).toEqual({ business_commits: 0, hydra_accept_puts: 0 });
    // B を確定 (A とは別の attempt・別の成功応答)
    const b = await api.post(select("ch-b", "new-b", firstProfile((await api.get("ch-b")).body)));
    expect(b.status).toBe(200);
    expect(mock.effects("ch-b")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
  });

  test("再開情報は challenge と attempt に結び付く: 別の challenge・未確定・不正な値では成功せず、何も変わらない", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e1" });
    const api = direct(mock);
    const profile = firstProfile((await api.get("ch-a")).body);
    await api.get("ch-b");
    const a = await api.post(select("ch-a", "sa", profile));
    const tokenA = (await api.get("ch-a")).body["resume_token"];
    // B は未確定: A の token も不正な値も 403。B は確定しない
    for (const token of [tokenA, "mock-resume-forged", ""]) {
      const refused = await api.post({ consent_challenge: "ch-b", resume_token: token });
      expect(refused.status).toBe(403);
      expect(refused.body).toEqual({ code: "not_permitted" });
    }
    expect(mock.effects("ch-b")).toEqual({ business_commits: 0, hydra_accept_puts: 0 });
    // B を確定してから A の token を B に使っても、B の成功は返さない
    const b = await api.post(select("ch-b", "sb", profile));
    expect((await api.post({ consent_challenge: "ch-b", resume_token: tokenA })).status).toBe(403);
    const tokenB = (await api.get("ch-b")).body["resume_token"];
    expect(tokenB).not.toBe(tokenA);
    expect(await api.post({ consent_challenge: "ch-b", resume_token: tokenB })).toEqual(b);
    expect(await api.post({ consent_challenge: "ch-a", resume_token: tokenA })).toEqual(a);
    expect(a.body["redirect_to"]).not.toBe(b.body["redirect_to"]);
    expect(mock.effects("ch-a")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
    expect(mock.effects("ch-b")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
  });

  test("別 subject (別のセッション) には、確定内容も再開情報も成功応答も渡さない (GET・再送・再開・別の提出)", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e1" });
    const owner = direct(mock);
    const stranger = direct(mock, "other-session");
    const profile = firstProfile((await owner.get("ch")).body);
    const done = await owner.post(select("ch", "sub", profile));
    const token = (await owner.get("ch")).body["resume_token"];
    for (const response of [
      await stranger.get("ch"),
      await stranger.post(select("ch", "sub", profile)),
      await stranger.post(select("ch", "sub-x", profile)),
      await stranger.post({ consent_challenge: "ch", resume_token: token }),
    ]) {
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ code: "not_permitted" });
    }
    expect(await owner.post({ consent_challenge: "ch", resume_token: token })).toEqual(done);
    expect(mock.effects("ch")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
  });

  test("E10(c): 確定の後に accept が 2 回失敗 → 3 回目で成功 (verified)。業務変更は 1 回、accept は 1→2→3→3。途中の GET は確定済み", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e1", post: "accept-outage-twice" });
    const api = direct(mock);
    const profile = firstProfile((await api.get("ch")).body);
    const body = select("ch", "sub-c1", profile, { include_private: true });
    expect((await api.post(body)).status).toBe(503);
    expect(mock.effects("ch")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
    // 障害中の GET は確定済み (選択画面に戻さない)
    const opened = await api.get("ch");
    expect(opened.body).toMatchObject({ type: "link_consent_committed", profile_name: "Alice", include_private: true });
    expect((await api.post(body)).status).toBe(503);
    expect(mock.effects("ch")).toEqual({ business_commits: 1, hydra_accept_puts: 2 });
    // 別の提出は 409 (consent_committed) で、accept も送らない
    expect((await api.post(select("ch", "sub-c2", profile))).body["code"]).toBe("consent_committed");
    expect(mock.effects("ch")).toEqual({ business_commits: 1, hydra_accept_puts: 2 });
    // 復旧: 元の本文の再送で成功 (保存内容で accept をやり直す)
    const third = await api.post(body);
    expect(third.status).toBe(200);
    expect(third.body["mode"]).toBe("new");
    expect(mock.effects("ch")).toEqual({ business_commits: 1, hydra_accept_puts: 3 });
    // verified: 再送・再開は保存済みの応答。accept は送らない
    expect(await api.post(body)).toEqual(third);
    expect(await api.post({ consent_challenge: "ch", resume_token: opened.body["resume_token"] })).toEqual(third);
    expect(mock.effects("ch")).toEqual({ business_commits: 1, hydra_accept_puts: 3 });
  });

  test("E10(d): 確定 (new) の後に accept が失敗 → 別タブの GET の resume_token で成功。mode は確定時の値 (skip も同様)", async () => {
    for (const [fixture, mode] of [["e1", "new"], ["e3", "skip"]] as const) {
      const mock = createLinkConsentMock(APP);
      mock.reset({ fixture, post: "accept-outage-once" });
      const api = direct(mock);
      const profile = firstProfile((await api.get("ch")).body);
      expect((await api.post(select("ch", "sub-d1", profile))).status).toBe(503);
      const tab = await api.get("ch");
      expect(tab.body["type"]).toBe("link_consent_committed");
      const resumed = await api.post({ consent_challenge: "ch", resume_token: tab.body["resume_token"] });
      expect(resumed.status).toBe(200);
      expect(resumed.body["mode"]).toBe(mode);
      expect(mock.effects("ch")).toEqual({ business_commits: 1, hydra_accept_puts: 2 });
    }
  });

  test("受付期限切れ (確定後に accept ができない): 410 consent_restart_required で、確定は戻さない (GET は確定済みのまま)", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e1", post: "restart" });
    const api = direct(mock);
    const profile = firstProfile((await api.get("ch")).body);
    const response = await api.post(select("ch", "sub", profile));
    expect(response.status).toBe(410);
    expect(response.body["code"]).toBe("consent_restart_required");
    expect((await api.get("ch")).body["type"]).toBe("link_consent_committed");
    expect(mock.effects("ch").business_commits).toBe(1);
  });

  test("同じ提出 ID に違う本文は 422 submission_mismatch (確定前の判定・確定した提出のどちらでも)。元の履歴は変わらない", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "five", post: "stale" });
    const api = direct(mock);
    const list = (await api.get("ch")).body;
    const [p1, p2] = [list["groups"][0].profiles[0], list["groups"][0].profiles[1]];
    const judged = await api.post(select("ch", "s", p1));
    expect(judged.body["code"]).toBe("selection_stale");
    expect((await api.post(select("ch", "s", p2))).status).toBe(422);
    expect(await api.post(select("ch", "s", p1))).toEqual(judged);
    const done = await api.post(select("ch", "t", p1));
    expect(done.status).toBe(200);
    expect((await api.post(select("ch", "t", p2))).body["code"]).toBe("submission_mismatch");
    expect(await api.post(select("ch", "t", p1))).toEqual(done);
    expect(mock.effects("ch").business_commits).toBe(1);
  });

  test("記録しないもの: 確定前の 5xx は再送のたびに判定する。consent_committed を返した未記録の提出も記録しない", async () => {
    const outage = createLinkConsentMock(APP);
    outage.reset({ fixture: "e1", post: "outage-once" });
    const api = direct(outage);
    const profile = firstProfile((await api.get("ch")).body);
    expect((await api.post(select("ch", "s", profile))).status).toBe(503);
    expect((await api.post(select("ch", "s", profile))).status).toBe(200);
    expect(outage.effects("ch").business_commits).toBe(1);
    // 確定済みの challenge への未記録の提出は、何度送っても 409 consent_committed (submission_mismatch にならない)
    for (const body of [select("ch", "x", profile), select("ch", "x", profile, { include_private: false })]) {
      expect((await api.post(body)).body["code"]).toBe("consent_committed");
    }
  });

  test("別のタブが先に確定していた状態 (post=committed): 409 consent_committed の再開情報で成功し、その後の GET も確定済み", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e1", post: "committed" });
    const api = direct(mock);
    const profile = firstProfile((await api.get("ch")).body);
    const conflict = await api.post(select("ch", "s", profile));
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({ code: "consent_committed", profile_name: "Alice", include_private: true });
    const resumed = await api.post({ consent_challenge: "ch", resume_token: conflict.body["resume_token"] });
    expect(resumed.status).toBe(200);
    expect((await api.get("ch")).body["resume_token"]).toBe(conflict.body["resume_token"]);
    expect(await api.post({ consent_challenge: "ch", resume_token: conflict.body["resume_token"] })).toEqual(resumed);
  });

  test("BFF: 同じハンドラで challenge A と B を交互に操作しても、upstream へ渡す challenge と提出 ID は画面ごとに対応し、確定状態は混ざらない", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e1" });
    const calls: { url: string; body: unknown }[] = [];
    const recording: FetchFn = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return mock.fetch(input, init);
    };
    let sequence = 0;
    const handler = createConsentHandler({
      emumetApiUrl: "http://unused.test", appOrigin: APP, linkConsent: true, fetch: recording, autoReturnDelayMs: null,
      newSubmissionId: () => `altsubmission${String(++sequence).padStart(8, "0")}`, kratosPublicUrl: "http://kratos.test", instanceHost: "emumet.example",
    });
    const pageA = await (await get(handler, "challenge-A-0001")).text();
    const pageB = await (await get(handler, "challenge-B-0002")).text();
    const formA = formFrom(pageA);
    const formB = formFrom(pageB);
    expect([formA.get("consent_challenge"), formB.get("consent_challenge")]).toEqual(["challenge-A-0001", "challenge-B-0002"]);
    expect(await (await submit(handler, formA)).text()).toContain(T.okTitle);
    // A は確定済み、B は未確定のまま
    expect(await (await get(handler, "challenge-A-0001")).text()).toContain(T.committedTitle);
    expect(await (await get(handler, "challenge-B-0002")).text()).toContain(T.chooseTitle);
    expect(await (await submit(handler, formB)).text()).toContain(T.okTitle);
    const posts = calls.filter((call) => call.url.endsWith("/oauth2/consent/link")).map((call) => call.body as Record<string, string>);
    expect(posts.map((body) => [body["consent_challenge"], body["submission_id"]]) as unknown).toEqual([["challenge-A-0001", formA.get("submission_id")], ["challenge-B-0002", formB.get("submission_id")]]);
    expect(mock.effects("challenge-A-0001")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
    expect(mock.effects("challenge-B-0002")).toEqual({ business_commits: 1, hydra_accept_puts: 1 });
  });

  test("E7: 選べない Profile (組織の Member) の提出は 403 not_permitted で、確定しない。再送も同じ", async () => {
    const mock = createLinkConsentMock(APP);
    mock.reset({ fixture: "e7" });
    const api = direct(mock);
    const list = (await api.get("ch")).body;
    const blocked = list["groups"].flatMap((group: any) => group.profiles).find((item: any) => !item.selectable);
    const first = await api.post(select("ch", "s", { profile_id: blocked.profile_id, selection_token: "forged" }));
    expect(first).toEqual({ status: 403, body: { code: "not_permitted" } });
    expect(await api.post(select("ch", "s", { profile_id: blocked.profile_id, selection_token: "forged" }))).toEqual(first);
    expect(mock.effects("ch")).toEqual({ business_commits: 0, hydra_accept_puts: 0 });
  });
});

describe("連携同意の mock: モック v9 の fixture と振る舞い", () => {
  test("reasons / reasons-many / blocked-many: 選べない理由が 2 種で、件数・畳み方がモックの SETS と同じ", async () => {
    const reasons = await (await get(setup({ fixture: "reasons" }).handler)).text();
    expect(reasons.match(/class="pf dis"/g)).toHaveLength(2);
    expect(reasons.match(/class="why tap"/g)).toHaveLength(1);
    expect(reasons.match(/<span class="why">/g)).toHaveLength(1);
    expect(reasons).not.toContain('id="hidden-list"');

    const many = await (await get(setup({ fixture: "reasons-many" }).handler)).text();
    expect(many).toContain(formatText(T.hiddenSome, { n: 3 }));
    const head = many.slice(many.indexOf('class="notehead"'), many.indexOf("</button>", many.indexOf('class="notehead"')));
    expect([...head.matchAll(/<\/svg>(\d+)<\/span>/g)].map((match) => Number(match[1]))).toEqual([2, 1]);

    const blocked = await (await get(setup({ fixture: "blocked-many" }).handler)).text();
    expect(blocked).toContain(formatText(T.hiddenAll, { n: 6 }));
    expect(blocked).toContain(T.noSelectable);
    expect(blocked).toContain('id="lc-next" data-go="s3" disabled');
    expect(blocked).not.toContain('id="lc-continue"');
  });

  test("long-name: client 名が POST のあとの結果画面まで届き、戻り先は origin で決まる", async () => {
    const { handler } = setup({ fixture: "long-name", post: "expired" });
    const page = await (await get(handler)).text();
    expect(page).toContain(`<div class="svc-name">${LONG_NAME}</div>`);
    const result = await (await submit(handler, formFrom(page))).text();
    expect(result).toContain(`<div class="small sec">${withPlace(T.expiredBody, LONG_NAME)}</div>`);
    expect(result).toContain(`<span class="bl">${withPlace(T.backToClient, LONG_NAME)}</span>`);
    expect(result).toContain('href="https://rat.town"');
    const other = await (await get(setup({ fixture: "e1" }).handler)).text();
    expect(other).not.toContain(LONG_NAME);
  });

  test("restart-home: 410 consent_restart_required に return_origin がなく、ホームだけの主ボタン。restart は origin あり", async () => {
    expect(isLinkConsentScenario({ post: "restart-home" })).toBe(true);
    const home = setup({ get: "committed", post: "restart-home" });
    const card = await (await get(home.handler)).text();
    const result = await (await submit(home.handler, formFrom(card))).text();
    expect(result).toContain(`<h1 class="title">${withPlace(T.restartTitle, null)}</h1>`);
    expect(result).toContain(`>${T.homeShort}</a>`);
    expect(result).not.toContain('<span class="bl">');
    const withOrigin = setup({ get: "committed", post: "restart" });
    const resumed = await (await submit(withOrigin.handler, formFrom(await (await get(withOrigin.handler)).text()))).text();
    expect(resumed).toContain('href="https://rat.town"');
    expect(resumed).toContain(`<span class="bl">${withPlace(T.backToClient, null)}</span>`);
  });
});
