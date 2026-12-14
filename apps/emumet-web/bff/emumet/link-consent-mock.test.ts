import { describe, expect, test } from "bun:test";
import { createConsentHandler } from "@shuttlepub/auth-bun";
import { TRANSLATIONS } from "@shuttlepub/auth-core";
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
    fetch: mock.fetch,
    autoReturnDelayMs: null,
    newSubmissionId: () => `mocksubmission${String(++sequence).padStart(6, "0")}`,
    kratosPublicUrl: "http://kratos.test",
    instanceHost: "emumet.example",
  });
  return { mock, handler };
}

const get = (handler: (request: Request) => Promise<Response>) =>
  handler(new Request(`${APP}/oauth2/consent?consent_challenge=mock-challenge`, { headers: { cookie: "ory_kratos_session=mock-session" } }));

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

const submit = (handler: (request: Request) => Promise<Response>, form: URLSearchParams) =>
  handler(new Request(`${APP}/oauth2/consent/link`, { method: "POST", headers: { origin: APP }, body: form }));

describe("連携同意の mock (LW-06)", () => {
  test("登録した fixture はすべて描画できる (契約の例 E1〜E8 を含む)", async () => {
    expect(LINK_CONSENT_MOCK_FIXTURES).toEqual(expect.arrayContaining(["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "official", "five", "many", "org", "empty", "blocked", "no-private"]));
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
    expect(e3.mock.posts()).toEqual([{ consent_challenge: "mock-challenge", submission_id: expect.any(String), profile_id: "p_E3", selection_token: "st_E3" }]);
  });

  test("moved: 1 回目は collection_moved、取り直した一覧は保持者が変わり未選択・帯つき。選び直すと成功", async () => {
    const { handler } = setup({ fixture: "e1", post: "moved" });
    const first = formFrom(await (await get(handler)).text());
    const afterConflict = await (await submit(handler, first)).text();
    expect(afterConflict).toContain("Alice");
    expect(afterConflict).toContain(T.movedBanner.split("{name}")[0] as string);
    expect(afterConflict).toContain("shuttle-y.example");
    expect(afterConflict).not.toMatch(/<input type="radio"[^>]*checked/);
    const retry = await (await submit(handler, formFrom(afterConflict, "allow", "p_E1"))).text();
    expect(retry).toContain(T.okTitle);
  });

  test("期限切れ (origin あり/ホームだけ)・失敗・再試行・確定済み・再同意不能の各状態", async () => {
    const withOrigin = await (await get(setup({ get: "expired" }).handler)).text();
    expect(withOrigin).toContain(T.expiredTitle);
    expect(withOrigin).toContain('href="https://rat.town"');
    const homeOnly = await (await get(setup({ get: "expired-home" }).handler)).text();
    expect(homeOnly).not.toContain(T.backToClient);
    expect(await (await get(setup({ get: "invalid-scope" }).handler)).text()).toContain(T.failTitle);
    const outage = setup({ post: "outage" });
    expect(await (await submit(outage.handler, formFrom(await (await get(outage.handler)).text()))).text()).toContain(T.outageBanner);
    const committedGet = await (await get(setup({ get: "committed" }).handler)).text();
    expect(committedGet).toContain(T.committedTitle);
    const restart = setup({ post: "restart" });
    expect(await (await submit(restart.handler, formFrom(await (await get(restart.handler)).text()))).text()).toContain(T.restartTitle);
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
