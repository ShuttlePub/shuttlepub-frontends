import { describe, expect, test } from "bun:test";
import { CONSENT_RETURN_TO_PATTERN, TRANSLATIONS, formatText, placeText } from "@shuttlepub/auth-core";
import { createConsentHandler, kratosSessionCookie, type FetchFn } from "./src/index.ts";
import E1 from "./contract/link-consent-api/examples/E1.json";
import E2 from "./contract/link-consent-api/examples/E2.json";
import E3 from "./contract/link-consent-api/examples/E3.json";
import E4 from "./contract/link-consent-api/examples/E4.json";
import E5 from "./contract/link-consent-api/examples/E5.json";
import E6 from "./contract/link-consent-api/examples/E6.json";
import E7 from "./contract/link-consent-api/examples/E7.json";
import E8 from "./contract/link-consent-api/examples/E8.json";
import E9 from "./contract/link-consent-api/examples/E9.json";
import E10 from "./contract/link-consent-api/examples/E10.json";

const APP = "http://emumet.test";
const API = "http://emumet-api.test";
const T = TRANSLATIONS.ja.linkConsent;
const REDIRECT = "http://client.test/callback?code=abc";
/** `{place}` を含む文言は整形してから期待値にする (テンプレートのまま toContain に渡さない)。 */
const withPlace = (template: string, name: string | null): string => formatText(template, { place: placeText("ja", name) });
const PRIVATE_LABEL = formatText(T.includePrivate, { term: T.includePrivateTerm });

type Call = { readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: Record<string, unknown> | undefined };
type Responder = (call: Call, index: number) => Response | Promise<Response>;

const KRATOS = "http://kratos.test";

function harness(responder: Responder, options: { readonly autoReturnDelayMs?: number | null; readonly kratosPublicUrl?: string; readonly instanceHost?: string | null } = {}) {
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (input, init) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    const call: Call = { url: String(input), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body };
    calls.push(call);
    return responder(call, calls.length);
  };
  let sequence = 0;
  const handler = createConsentHandler({
    emumetApiUrl: API,
    appOrigin: APP,
    linkConsent: true,
    fetch: fetchFn,
    autoReturnDelayMs: options.autoReturnDelayMs === undefined ? null : options.autoReturnDelayMs,
    newSubmissionId: () => `submission${String(++sequence).padStart(8, "0")}`,
    ...(options.kratosPublicUrl === undefined ? {} : { kratosPublicUrl: options.kratosPublicUrl }),
    ...(options.instanceHost === undefined ? {} : { instanceHost: options.instanceHost }),
  });
  return { calls, handler };
}

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

function problem(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ code, ...extra }), { status, headers: { "Content-Type": "application/problem+json" } });
}

type Handler = (request: Request) => Promise<Response>;

function getRequest(challenge: string, headers: Record<string, string> = {}): Request {
  return new Request(`${APP}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`, { headers });
}

function postRequest(entries: readonly (readonly [string, string])[], headers: Record<string, string> = {}): Request {
  return new Request(`${APP}/oauth2/consent/link`, {
    method: "POST",
    headers: { origin: APP, ...headers },
    body: new URLSearchParams(entries.map(([name, value]) => [name, value])),
  });
}

function unescapeHtml(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

type Control = { readonly name: string; readonly value: string; readonly type: string; readonly checked: boolean; readonly disabled: boolean };

function attributesOf(tag: string): Record<string, string | true> {
  const result: Record<string, string | true> = {};
  for (const match of tag.matchAll(/\s([a-z-]+)(?:="([^"]*)")?/g)) {
    result[match[1] as string] = match[2] === undefined ? true : unescapeHtml(match[2]);
  }
  return result;
}

function formOf(html: string, index = 0): string {
  const forms = [...html.matchAll(/<form\b[\s\S]*?<\/form>/g)].map((match) => match[0]);
  const form = forms[index];
  if (form === undefined) throw new Error(`form #${index} not found`);
  return form;
}

function controlsOf(form: string): Control[] {
  return [...form.matchAll(/<input\b[^>]*>/g)].map((match) => {
    const attrs = attributesOf(match[0]);
    return {
      name: typeof attrs["name"] === "string" ? attrs["name"] : "",
      value: typeof attrs["value"] === "string" ? attrs["value"] : "",
      type: typeof attrs["type"] === "string" ? attrs["type"] : "text",
      checked: attrs["checked"] === true,
      disabled: attrs["disabled"] === true,
    };
  });
}

function checkedProfile(html: string): string | null {
  const radios = controlsOf(formOf(html)).filter((control) => control.type === "radio" && !control.disabled);
  return radios.find((radio) => radio.checked)?.value ?? null;
}

/** ブラウザが form を送るときの値 (hidden・チェック済みの checkbox・選んだ radio・押したボタン) を再現する。 */
function browserSubmit(html: string, options: { readonly pick?: string; readonly toggle?: Readonly<Record<string, boolean>>; readonly decision?: "allow" | "deny"; readonly form?: number } = {}): [string, string][] {
  const entries: [string, string][] = [];
  for (const control of controlsOf(formOf(html, options.form ?? 0))) {
    if (control.disabled) continue;
    if (control.type === "hidden") entries.push([control.name, control.value]);
    if (control.type === "checkbox" && (options.toggle?.[control.name] ?? control.checked)) entries.push([control.name, control.value]);
    if (control.type === "radio") {
      const selected = options.pick === undefined ? control.checked : control.value === options.pick;
      if (selected) entries.push([control.name, control.value]);
    }
  }
  entries.push(["decision", options.decision ?? "allow"]);
  return entries;
}

function normalize(body: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  return body === undefined ? undefined : { ...body, ...(body["submission_id"] === undefined ? {} : { submission_id: "<submission_id>" }) };
}

type Example = { readonly id: string; readonly get: { readonly body: unknown }; readonly post: { readonly body: Record<string, unknown> }; readonly success: { readonly body: Record<string, unknown> } };
const asExample = (value: unknown): Example => value as Example;

const SELECTION_EXAMPLES: ReadonlyArray<{ readonly example: Example; readonly toggle?: Record<string, boolean>; readonly expectedBody: Record<string, unknown> }> = [
  { example: asExample(E1), expectedBody: asExample(E1).post.body },
  { example: asExample(E2), expectedBody: asExample(E2).post.body },
  // E3 の POST の例は skip なのに include_private を持たない。実際の Emumet (7467e9a) は必須の bool で受けて 400 にするので、BFF は false を足して送る
  { example: asExample(E3), expectedBody: { ...asExample(E3).post.body, include_private: false } },
  { example: asExample(E4), expectedBody: asExample(E4).post.body },
  // E5 は保存値オフ (private_initial=false) から本人がオンへ切り替えた POST
  { example: asExample(E5), toggle: { "ip:p_E5": true }, expectedBody: asExample(E5).post.body },
  // E6 の例の POST は include_private=true を「サーバーが無視する」入力。skip の画面は非公開の欄を持たないので、BFF は false を送る
  { example: asExample(E6), expectedBody: { ...asExample(E6).post.body, include_private: false } },
  { example: asExample(E8), expectedBody: asExample(E8).post.body },
];

function challengeOf(example: Example): string {
  return example.post.body["consent_challenge"] as string;
}

describe("契約の例からの試験 (LW-05): BFF が作る POST は例の POST と一致する", () => {
  for (const { example, toggle, expectedBody } of SELECTION_EXAMPLES) {
    test(`${example.id}: GET → 表示 → POST → 成功`, async () => {
      const { calls, handler } = harness((call) => (call.method === "GET" ? json(200, example.get.body) : json(200, { ...example.success.body, redirect_to: REDIRECT })));
      const page = await handler(getRequest(challengeOf(example)));
      expect(page.status).toBe(200);
      const html = await page.text();
      const profileId = expectedBody["profile_id"] as string;
      expect(checkedProfile(html)).toBe(profileId);

      const response = await handler(postRequest(browserSubmit(html, { pick: profileId, ...(toggle === undefined ? {} : { toggle }) })));
      expect(response.status).toBe(200);
      const post = calls[1];
      expect(post?.url).toBe(`${API}/oauth2/consent/link`);
      expect(post?.method).toBe("POST");
      expect(normalize(post?.body)).toEqual(normalize(expectedBody));
      expect(typeof post?.body?.["submission_id"]).toBe("string");
      expect((post?.body?.["submission_id"] as string).length).toBeGreaterThanOrEqual(16);

      const result = await response.text();
      const mode = example.success.body["mode"];
      expect(result).toContain(mode === "skip" ? T.okSkipTitle : T.okTitle);
      expect(result).toContain(`href="${REDIRECT}"`);
    });
  }
});

type Json = Record<string, unknown>;
const body = (example: unknown): Json => (example as { get: { body: Json } }).get.body;

function profileOf(example: unknown, index = 0): Json {
  const groups = body(example)["groups"] as { profiles: Json[] }[];
  return (groups[0] as { profiles: Json[] }).profiles[index] as Json;
}

function withProfiles(example: unknown, groups: unknown[], requestedPrivate = true): Json {
  const source = body(example);
  return { ...source, requested: { ...(source["requested"] as Json), private: requestedPrivate }, groups };
}

function personal(profiles: Json[]): Json {
  return { kind: "personal", profiles };
}

function organization(name: string, role: string, profiles: Json[]): Json {
  return { kind: "organization", org_name: name, role, profiles };
}

function profile(id: string, overrides: Json = {}): Json {
  return {
    ...profileOf(E1),
    profile_id: id,
    display_name: `Name ${id}`,
    username: `user_${id}`,
    selection_token: `st_${id}`,
    ...overrides,
  };
}

const blocked = (id: string): Json => profile(id, { selectable: false, reason: "org_role", mode: null, collection: null, private_initial: null, selection_token: null });

async function show(data: unknown, challenge = "ch_x"): Promise<string> {
  const { handler } = harness(() => json(200, data));
  return (await handler(getRequest(challenge))).text();
}

describe("画面の状態 (LW-01・LW-03): 契約の GET から描く", () => {
  test("link 同意の応答は Referrer-Policy: same-origin (no-referrer だとブラウザが Origin: null を付けて自分の POST が CSRF 検査で 403 になる)", async () => {
    const { handler } = harness(() => json(200, body(E1)));
    const response = await handler(getRequest("ch_x"));
    expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
  });

  test("E1: 必須の 3 行、非公開トグル (オン)、詳細の説明", async () => {
    const html = await show(body(E1));
    const confirm = html.slice(html.indexOf('data-step="s3-0"'));
    expect(confirm.match(/class="perm2"/g)).toHaveLength(3);
    expect(confirm.match(/class="req"/g)).toHaveLength(3);
    expect(confirm).toContain(T.permSignName);
    expect(confirm).toContain(T.permReceiveName);
    expect(confirm).toContain(T.permCollectionName);
    expect(confirm).toContain(`aria-label="${PRIVATE_LABEL} (${T.includePrivateOptional})"`);
    expect(confirm).toContain(`>${T.includePrivateTerm}</button>`);
    expect(confirm).toContain(`role="tooltip" hidden>${T.includePrivateHelp}</div>`);
    expect(controlsOf(formOf(html)).find((control) => control.name === "ip:p_E1")?.checked).toBe(true);
    expect(html).not.toContain("<img");
  });

  test("requested.private が false なら非公開トグルを出さず、include_private=false を送る", async () => {
    const data = withProfiles(E1, [personal([profileOf(E1)])], false);
    const { calls, handler } = harness((call) => (call.method === "GET" ? json(200, data) : json(200, { redirect_to: REDIRECT, mode: "new" })));
    const html = await (await handler(getRequest("ch_E1"))).text();
    expect(html).not.toContain('name="ip:');
    expect(html).not.toContain('class="term"');
    expect(html).not.toContain('role="tooltip"');
    expect(html).not.toContain(T.includePrivateHelp);
    await handler(postRequest(browserSubmit(html)));
    expect(calls[1]?.body?.["include_private"]).toBe(false);
  });

  test("E2: 🔗 と「⇄ X から移す」", async () => {
    const html = await show(body(E2));
    expect(html).toContain(formatText(T.moveFrom, { host: "shuttle-x.example" }));
    expect(html).toContain('class="chip lnk"');
    expect(html).not.toContain('class="chip ok"');
  });

  test("E3: ✓ だけで確認を持たず、「この Profile で続ける」で送る", async () => {
    const html = await show(body(E3));
    expect(html).toContain('class="chip ok"');
    expect(html).not.toContain('data-step="s3-');
    expect(html).toMatch(/id="lc-continue" name="decision" value="allow"\s+>/);
    expect(html).toMatch(/id="lc-next"[^>]*hidden/);
    expect(html).toContain('<span class="skip"></span>');
  });

  test("E4: ✓ と 🔗 を併記し、確認に ⇄ を出す (非公開は保存値のオン)", async () => {
    const html = await show(body(E4));
    expect(html).toContain('class="chip ok"');
    expect(html).toContain('class="chip lnk"');
    expect(html).toContain(formatText(T.moveFrom, { host: "shuttle-x.example" }));
    expect(controlsOf(formOf(html)).find((control) => control.name === "ip:p_E4")?.checked).toBe(true);
  });

  test("E5: 付け直し。⇄ なし、非公開の初期値は保存値のオフ", async () => {
    const html = await show(body(E5));
    expect(html).toContain('class="chip ok"');
    expect(html).not.toContain('class="chip lnk"');
    expect(html).not.toContain(T.moveFrom.split("{host}")[1] as string);
    expect(controlsOf(formOf(html)).find((control) => control.name === "ip:p_E5")?.checked).toBe(false);
  });

  test("E6: skip なので確認も非公開トグルも出さない", async () => {
    const html = await show(body(E6));
    expect(html).not.toContain("ip:p_E6");
    expect(html).not.toContain('class="term"');
    expect(html).not.toContain(T.includePrivateHelp);
  });

  test("E7: Member の行は選べず、🔒 権限なしをタップで「Owner/Admin のみ」(aria 付き)", async () => {
    const html = await show(body(E7));
    expect(checkedProfile(html)).toBe("p_E7_personal");
    const disabled = controlsOf(formOf(html)).filter((control) => control.type === "radio" && control.disabled);
    expect(disabled).toHaveLength(1);
    expect(html).toMatch(/<button type="button" class="why tap" data-toggle="why-1" aria-expanded="false" aria-controls="why-1">/);
    expect(html).toContain(`<span class="whymore" id="why-1" hidden>${T.ownerAdminOnly}</span></button>`);
    expect(html).toContain(T.noPermission);
    expect(html).not.toContain('selection_token:p_E7_org" value="st');
  });

  test("E8: client_id のない旧 link の保持者も 🔗 + ⇄ で示す", async () => {
    const html = await show(body(E8));
    expect(html).toContain(formatText(T.moveFrom, { host: "legacy.example" }));
  });

  test("A 初期選択: 先頭の選べる Profile (サーバーの順序)。組織の選べない行が先でも選ばない", async () => {
    const data = withProfiles(E1, [organization("Org", "member", [blocked("o1")]), personal([profile("a"), profile("b")])]);
    expect(checkedProfile(await show(data))).toBe("a");
  });

  test("B Profile がない / 全件選べない: 「Profile を作成」だけ (return_to は同意の URL)", async () => {
    const expected = `${APP}/accounts/new?return_to=${encodeURIComponent("/oauth2/consent?consent_challenge=ch_x")}`;
    for (const groups of [[], [organization("Org", "member", [blocked("o1"), blocked("o2")])]]) {
      const html = await show(withProfiles(E1, groups));
      expect(html).toContain(`href="${expected}"`);
      expect(html).toContain(T.createProfile);
      // 戻る (アイコン) と無効な「次へ」は導線に数えない (D109 B)。押せる <a> は「作成」だけ
      expect(html).toContain('id="lc-next" data-go="s3" disabled');
      expect(html).not.toContain('id="lc-continue"');
      expect([...html.matchAll(/<a\b[^>]*>/g)].map((match) => match[0])).toEqual([`<a class="btn outline sm" href="${expected}">`]);
      expect(decodeURIComponent(expected.split("return_to=")[1] as string)).toMatch(CONSENT_RETURN_TO_PATTERN);
    }
  });

  test("6 件以上は選べない Profile を畳み、5 件以下は理由つきで並べる", async () => {
    const many = withProfiles(E1, [personal([1, 2, 3, 4, 5].map((n) => profile(`p${n}`))), organization("Org", "member", [blocked("o1"), blocked("o2")])]);
    const folded = await show(many);
    expect(folded).toContain('id="hidden-list"');
    expect(folded).toContain(formatText(T.hiddenSome, { n: 2 }));
    expect(folded.match(/class="pf dis"/g)).toBeNull();

    const few = withProfiles(E1, [personal([profile("p1")]), organization("Org", "member", [blocked("o1")])]);
    const listed = await show(few);
    expect(listed).not.toContain('id="hidden-list"');
    expect(listed.match(/class="pf dis"/g)).toHaveLength(1);
  });

  test("公式の印は公式のときだけ。client 名・Profile 名はエスケープする", async () => {
    const official = { ...body(E1), client: { ...(body(E1)["client"] as Json), official: true, name: "<b>Rat</b>" } };
    const html = await show(official);
    expect(html).toContain(`aria-label="${T.officialLabel}"`);
    expect(html).toContain("&lt;b&gt;Rat&lt;/b&gt;");
    expect(html).not.toContain("<b>Rat</b>");
    expect(await show(body(E1))).not.toContain(`aria-label="${T.officialLabel}"`);
  });

  test("選択画面を描くたびに新しい提出 ID (hex 32 文字以上) を hidden に持つ", async () => {
    const { handler } = harness(() => json(200, body(E1)));
    const first = browserSubmit(await (await handler(getRequest("c"))).text()).find(([name]) => name === "submission_id");
    const second = browserSubmit(await (await handler(getRequest("c"))).text()).find(([name]) => name === "submission_id");
    expect(first?.[1]).not.toBe(second?.[1]);
    const real = createConsentHandler({ emumetApiUrl: API, appOrigin: APP, linkConsent: true, fetch: async () => json(200, body(E1)) });
    const id = browserSubmit(await (await real(getRequest("c"))).text()).find(([name]) => name === "submission_id")?.[1] ?? "";
    expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  test("通常の同意 (show_consent) は従来どおりの画面で、link 用の部品を含まない", async () => {
    const { handler } = harness(() => json(200, { action: "show_consent", consent_challenge: "c1", client_name: "My App", requested_scope: ["openid"] }));
    const html = await (await handler(getRequest("c1"))).text();
    expect(html).toContain('action="/oauth2/consent"');
    expect(html).not.toContain('id="lc-form"');
  });
});

const E1_GET = body(E1);
const E3_GET = body(E3);

/** GET は example を返し、POST はキューの応答を順に返す。GET の取り直しも記録する。 */
function scripted(gets: unknown[], posts: (Response | Error)[]) {
  let postIndex = 0;
  let getIndex = 0;
  return harness((call) => {
    if (call.method === "GET") {
      const next = gets[Math.min(getIndex++, gets.length - 1)];
      return next instanceof Response ? next : json(200, next);
    }
    if (call.url.endsWith("/oauth2/consent")) return new Response(null, { status: 302, headers: { Location: "http://client.test/denied?error=access_denied" } });
    const next = posts[Math.min(postIndex++, posts.length - 1)];
    if (next instanceof Error) throw next;
    return next as Response;
  });
}

const SUCCESS = (mode: string): Response => json(200, { redirect_to: REDIRECT, mode });

async function open(handler: Handler, challenge = "ch_E1"): Promise<string> {
  return (await handler(getRequest(challenge))).text();
}

describe("応答ごとの表示 (LW-02・C-13・C-15・C-17)", () => {
  test("200: 成功。自動で戻す設定のときだけ data-auto-return を持つ", async () => {
    const auto = harness((call) => (call.method === "GET" ? json(200, E1_GET) : SUCCESS("new")), { autoReturnDelayMs: 1500 });
    const html = await open(auto.handler);
    const text = await (await auto.handler(postRequest(browserSubmit(html)))).text();
    expect(text).toContain(`data-auto-return="${REDIRECT}"`);
    expect(text).toContain('data-delay="1500"');
    expect(text).toContain(formatText(T.returningTo, { service: "Shuttle A" }));
    expect(text).toContain("@alice");
    const manual = scripted([E1_GET], [SUCCESS("new")]);
    const manualText = await (await manual.handler(postRequest(browserSubmit(await open(manual.handler))))).text();
    expect(manualText).not.toContain('data-auto-return="');
  });

  test("409 collection_moved (E10 a・f): 同じ challenge を GET し直し、新しい提出 ID・未選択・承認どおりの帯", async () => {
    const moved = problem(409, "collection_moved", { profile_name: "Alice" });
    const refreshed = withProfiles(E2, [personal([{ ...profileOf(E2), profile_id: "p_E1", selection_token: "st_new" }])]);
    const { calls, handler } = scripted([E1_GET, refreshed], [moved]);
    const first = await open(handler);
    const response = await handler(postRequest(browserSubmit(first), { cookie: "ory_kratos_session=S1; app=x" }));
    const html = await response.text();
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST", "GET"]);
    expect(calls[2]?.url).toBe(`${API}/oauth2/consent?consent_challenge=ch_E1`);
    expect(calls[2]?.headers["Cookie"]).toBe("ory_kratos_session=S1");
    expect(html).toContain(formatText(T.movedBanner, { name: "Alice" }));
    expect(html).toContain('<section data-step="s2" >');
    expect(html).toContain('<section data-step="s1" hidden>');
    expect(checkedProfile(html)).toBeNull();
    expect(html).toContain('id="lc-next" data-go="s3" disabled');
    const oldId = browserSubmit(first).find(([name]) => name === "submission_id")?.[1];
    const newId = browserSubmit(html).find(([name]) => name === "submission_id")?.[1];
    expect(newId).not.toBe(oldId);
    expect(browserSubmit(html, { pick: "p_E1" }).find(([name]) => name === "selection_token:p_E1")?.[1]).toBe("st_new");
  });

  test("409 selection_stale (E10 e): 帯なしで Profile 選択に戻り、初期選択がある", async () => {
    const { calls, handler } = scripted([E1_GET], [problem(409, "selection_stale")]);
    const html = await (await handler(postRequest(browserSubmit(await open(handler))))).text();
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST", "GET"]);
    expect(html).not.toContain(T.movedBanner.split("{name}")[0] as string);
    expect(html).not.toContain('role="alert"');
    expect(html).toContain('<section data-step="s2" >');
    expect(checkedProfile(html)).toBe("p_E1");
  });

  test("403 not_permitted / 422 profile_unavailable は失敗。再開の情報を含まない", async () => {
    for (const response of [problem(403, "not_permitted"), problem(422, "profile_unavailable")]) {
      const { handler } = scripted([E1_GET], [response]);
      const html = await (await handler(postRequest(browserSubmit(await open(handler))))).text();
      expect(html).toContain(T.failTitle);
      expect(html).not.toContain("resume_token");
      expect(html).not.toContain(T.retry);
    }
  });

  test("422 submission_mismatch は失敗 (BFF の不具合として記録する)", async () => {
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    try {
      const { handler } = scripted([E1_GET], [problem(422, "submission_mismatch")]);
      const html = await (await handler(postRequest(browserSubmit(await open(handler))))).text();
      expect(html).toContain(T.failTitle);
      expect(errors.some((args) => String(args[0]).includes("submission_mismatch"))).toBe(true);
    } finally {
      console.error = original;
    }
  });

  test("409 consent_committed: 確定した選択の名前と resume_token での再試行だけ。再開 POST は {challenge, resume_token} だけ", async () => {
    const committed = problem(409, "consent_committed", { profile_name: "Alice", include_private: true, resume_token: "rt_2" });
    const { calls, handler } = scripted([E1_GET], [committed, SUCCESS("new")]);
    const card = await (await handler(postRequest(browserSubmit(await open(handler))))).text();
    expect(card).toContain(T.committedTitle);
    expect(card).toContain(formatText(T.committedBody, { name: "Alice" }));
    expect(card).not.toContain("selection_token");
    expect(card).not.toContain("submission_id");
    const resumed = await (await handler(postRequest(browserSubmit(card)))).text();
    expect(calls[2]?.body).toEqual({ consent_challenge: "ch_E1", resume_token: "rt_2" });
    expect(resumed).toContain(T.okTitle);
  });

  test("GET の link_consent_committed (別タブ・再読み込み) から再開でき、new と skip がそれぞれ正しい成功表示になる (E10 d)", async () => {
    for (const mode of ["new", "skip"] as const) {
      const { calls, handler } = scripted([{ type: "link_consent_committed", profile_name: "Alice", include_private: true, resume_token: "rt_1" }], [SUCCESS(mode)]);
      const card = await (await handler(getRequest("ch_E10"))).text();
      expect(card).toContain(T.committedTitle);
      const result = await (await handler(postRequest(browserSubmit(card)))).text();
      expect(calls[1]?.body).toEqual({ consent_challenge: "ch_E10", resume_token: "rt_1" });
      expect(result).toContain(mode === "skip" ? T.okSkipTitle : T.okTitle);
      expect(result).toContain(`href="${REDIRECT}"`);
    }
  });

  test("409 consent_in_progress・5xx・通信断: 同じ提出 ID と本文で送り直せる「再試行」だけを出す (E10 c)", async () => {
    for (const failure of [problem(409, "consent_in_progress"), problem(503, "unavailable"), new Error("connection refused")]) {
      const { calls, handler } = scripted([E1_GET], [failure, SUCCESS("new")]);
      const entries = browserSubmit(await open(handler));
      const card = await (await handler(postRequest(entries))).text();
      expect(card).toContain(T.outageBanner);
      expect(card).toContain(T.retry);
      expect(card).not.toContain(T.restartBody);
      expect(card).not.toContain(T.movedBanner.split("{name}")[0] as string);
      // モックどおり Profile 選択画面に帯と「再試行」が同居し、一覧はそのまま、主ボタンは無効 (一覧を取り直さない)
      expect(card).toContain('<section data-step="s2" >');
      expect(card).toContain(T.chooseTitle);
      expect(card).toContain('<div inert>');
      expect(card).toContain('data-frozen');
      expect(card).toMatch(/id="lc-next" data-go="s3" disabled/);
      expect(card).toMatch(/id="lc-continue" name="decision" value="allow" disabled/);
      expect(card).toContain('<button type="submit" form="lc-retry"');
      expect(checkedProfile(card)).toBe("p_E1");
      // 再試行は保持している同じ提出 ID・同じ本文
      const originalId = entries.find(([name]) => name === "submission_id")?.[1];
      expect(browserSubmit(card).find(([name]) => name === "submission_id")?.[1]).toBe(originalId);
      const done = await handler(postRequest(browserSubmit(card, { form: 1 })));
      expect(await done.text()).toContain(T.okTitle);
      expect(calls[2]?.body).toEqual(calls[1]?.body);
      expect(calls.filter((call) => call.method === "GET")).toHaveLength(1);
    }
  });

  test("障害が続いても、再試行の帯は同じ提出 ID・同じ本文のまま (一覧を描き直しても提出は作り直さない)。list_data が無ければ縮退のカード", async () => {
    const { calls, handler } = scripted([E1_GET], [problem(503, "unavailable"), problem(503, "unavailable"), SUCCESS("new")]);
    const first = await (await handler(postRequest(browserSubmit(await open(handler))))).text();
    const second = await (await handler(postRequest(browserSubmit(first, { form: 1 })))).text();
    expect(second).toContain('<button type="submit" form="lc-retry"');
    expect(calls[2]?.body).toEqual(calls[1]?.body);
    expect(await (await handler(postRequest(browserSubmit(second, { form: 1 })))).text()).toContain(T.okTitle);
    expect(calls[3]?.body).toEqual(calls[1]?.body);
    const withoutList = (await open(scripted([E1_GET], []).handler)).replace(/<input type="hidden" name="list_data"[^>]*>/g, "");
    const degraded = scripted([E1_GET], [problem(503, "unavailable")]);
    await open(degraded.handler);
    const card = await (await degraded.handler(postRequest(browserSubmit(withoutList)))).text();
    expect(card).toContain(T.outageBanner);
    expect(card).not.toContain(T.chooseTitle);
  });

  test("410 consent_restart_required はこのときだけ「接続元から同意をやり直す」。5xx では出さない", async () => {
    const restart = scripted([E1_GET], [problem(410, "consent_restart_required", { return_origin: "https://shuttle-a.example" })]);
    const html = await (await restart.handler(postRequest(browserSubmit(await open(restart.handler))))).text();
    expect(html).toContain(withPlace(T.restartTitle, "Shuttle A"));
    expect(html).toContain(T.restartBody);
    expect(html).toContain('href="https://shuttle-a.example"');
    const outage = scripted([E1_GET], [problem(500, "internal")]);
    expect(await (await outage.handler(postRequest(browserSubmit(await open(outage.handler))))).text()).not.toContain(T.restartBody);
  });

  test("C 期限切れ: return_origin があるときだけ「接続元に戻る」。なければホームだけ (ブラウザの値は使わない)", async () => {
    const withOrigin = harness(() => problem(410, "consent_expired", { return_origin: "https://shuttle-a.example" }));
    const a = await (await withOrigin.handler(getRequest("c"))).text();
    expect(a).toContain(T.expiredTitle);
    expect(a).toContain('href="https://shuttle-a.example"');
    expect(a).toContain(`href="${APP}/"`);
    const homeOnly = harness(() => problem(410, "consent_expired", { return_origin: null }));
    const b = await (await homeOnly.handler(getRequest("c", { referer: "https://evil.example/" }))).text();
    expect(b).toContain(`href="${APP}/"`);
    expect(b).not.toContain('<span class="bl">');
    expect(b).toContain(`>${T.homeShort}</a>`);
    const forged = harness(() => problem(410, "consent_expired", { return_origin: "javascript:alert(1)" }));
    expect(await (await forged.handler(getRequest("c"))).text()).not.toContain('<span class="bl">');
    const post = scripted([E1_GET], [problem(410, "consent_expired", { return_origin: "https://shuttle-a.example" })]);
    expect(await (await post.handler(postRequest(browserSubmit(await open(post.handler))))).text()).toContain(T.expiredTitle);
  });

  test("GET の 403 (subject 不一致)・400 (E9 発行条件。redirect_to なし) は失敗の画面で、選択も再開情報も出さない", async () => {
    for (const response of [problem(403, "not_permitted"), problem(E9.get.status, E9.get.problem.code)]) {
      const { handler } = harness(() => response.clone());
      const html = await (await handler(getRequest("c"))).text();
      expect(html).toContain(T.failTitle);
      expect(html).not.toContain("resume_token");
      expect(html).not.toContain('id="lc-form"');
    }
  });

  test("E9: GET の 400 に Emumet が返した redirect_to があれば、BFF はそこへ遷移する (接続元へ OAuth エラーとして戻る)", async () => {
    const hydra = "http://hydra.test/oauth2/auth?client_id=c&consent_verifier=v";
    for (const code of [E9.get.problem.code, E9.variants[2]?.problem?.code ?? "invalid_request"]) {
      const { calls, handler } = harness(() => problem(E9.get.status, code, { redirect_to: hydra }));
      const response = await handler(getRequest("c"));
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(hydra);
      expect(calls.map((call) => call.method)).toEqual(["GET"]);
    }
  });

  test("E9: 遷移先は Emumet の応答の値だけ。検査に通らない値・空・文字列でない値は失敗の画面で、ブラウザが送った値は使わない", async () => {
    for (const redirectTo of ["javascript:alert(1)", "data:text/html,x", "", "/relative", 42, null]) {
      const { handler } = harness(() => problem(400, "invalid_scope", { redirect_to: redirectTo }));
      const response = await handler(getRequest("c"));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toContain(T.failTitle);
    }
    const { calls, handler } = harness(() => problem(400, "invalid_scope"));
    const forged = await handler(new Request(`${APP}/oauth2/consent?consent_challenge=c&redirect_to=${encodeURIComponent("http://evil.test/")}`));
    expect(forged.status).toBe(200);
    expect(forged.headers.get("location")).toBeNull();
    expect(calls.length).toBe(1);
  });

  test("E9: 403 は redirect_to が付いていても遷移しない (subject の照合に失敗したとき Emumet は reject も redirect_to も返さない)", async () => {
    const { handler } = harness(() => problem(403, "not_permitted", { redirect_to: "http://hydra.test/oauth2/auth?consent_verifier=v" }));
    const response = await handler(getRequest("c"));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toContain(T.failTitle);
  });

  test("E7: 偽造した Member の Profile を送っても 403 は失敗で、本文は例の POST と一致する", async () => {
    const e7 = E7 as unknown as { post: { body: Json } };
    const { calls, handler } = scripted([body(E7)], [problem(403, "not_permitted")]);
    const entries: [string, string][] = [
      ["consent_challenge", "ch_E7"], ["submission_id", "submission-forged-0001"], ["profile_id", "p_E7_org"],
      ["selection_token:p_E7_org", "st_forged"], ["ipf:p_E7_org", "1"], ["ip:p_E7_org", "1"], ["decision", "allow"],
    ];
    const html = await (await handler(postRequest(entries))).text();
    expect(html).toContain(T.failTitle);
    expect(normalize(calls[0]?.body)).toEqual(normalize(e7.post.body));
  });

  test("キャンセル (×): 拒否を Emumet に送り、接続元へ戻る中止の画面を出す", async () => {
    const { calls, handler } = scripted([E1_GET], [SUCCESS("new")]);
    const html = await (await handler(postRequest(browserSubmit(await open(handler), { decision: "deny" }), { cookie: "ory_kratos_session=S1" }))).text();
    expect(calls[1]?.url).toBe(`${API}/oauth2/consent`);
    expect(calls[1]?.body).toEqual({ consent_challenge: "ch_E1", accept: false });
    expect(calls[1]?.headers["Cookie"]).toBe("ory_kratos_session=S1");
    expect(html).toContain(T.denyTitle);
    expect(html).toContain('href="http://client.test/denied?error=access_denied"');
  });

  test("不正な POST は Emumet を呼ばずに 400・クロスオリジンは 403", async () => {
    const { calls, handler } = scripted([E1_GET], [SUCCESS("new")]);
    const missing = await handler(postRequest([["decision", "allow"]]));
    expect(missing.status).toBe(400);
    const shortId = await handler(postRequest([["consent_challenge", "c"], ["submission_id", "short"], ["profile_id", "p"], ["selection_token:p", "t"], ["decision", "allow"]]));
    expect(shortId.status).toBe(400);
    const cross = await handler(postRequest(browserSubmit(await open(handler)), { origin: "http://evil.test" }));
    expect(cross.status).toBe(403);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);
    const method = await handler(new Request(`${APP}/oauth2/consent/link`));
    expect(method.status).toBe(405);
  });
});

describe("アカウント表示と acct のホスト (v7 の照合差異 A・C)", () => {
  const E1_BODY = body(E1);

  test("acct は設定された Emumet の公開ホスト付き (@username@host)。設定が無ければ @username だけ", async () => {
    const withHost = harness(() => json(200, E1_BODY), { instanceHost: "emumet.example" });
    const html = await (await withHost.handler(getRequest("c"))).text();
    expect(html).toContain("@alice@emumet.example");
    const without = harness(() => json(200, E1_BODY));
    const plain = await (await without.handler(getRequest("c"))).text();
    expect(plain).toContain(">@alice<");
    expect(plain).not.toContain("@alice@");
  });

  test("whoami の traits.email を、ナビと接続要求の「現在のアカウント」行に出す。別アカウントはアイコンだけのボタン (aria-label 付き)", async () => {
    const { calls, handler } = harness((call) => (call.url.startsWith(KRATOS)
      ? json(200, { identity: { traits: { email: "alice@example.com" } } })
      : json(200, E1_BODY)), { kratosPublicUrl: KRATOS });
    const html = await (await handler(getRequest("c", { cookie: "ory_kratos_session=S1; app=x" }))).text();
    const whoami = calls.find((call) => call.url === `${KRATOS}/sessions/whoami`);
    expect(whoami?.headers["Cookie"]).toBe("ory_kratos_session=S1");
    expect(html).toContain('<span class="nav-user">');
    expect(html.match(/alice@example\.com/g)?.length).toBe(2);
    const switcher = html.match(/<button type="submit" form="lc-switch" class="ibtn"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(switcher).toContain(`aria-label="${T.switchAccount}"`);
    expect(switcher).toContain(`title="${T.switchAccount}"`);
    // 押した時点でログアウトする POST (同じ challenge に戻るリンクではない)。ボタンは #lc-form の外の別の form を指す
    expect(html).toContain('<form id="lc-switch" method="post" action="/oauth2/consent/switch"><input type="hidden" name="consent_challenge" value="c"></form>');
    expect(html).not.toMatch(/<a class="ibtn"/);
    expect(html).not.toContain(`<span>${T.switchAccount}</span>`);
  });

  test("whoami が取れない (cookie なし・失敗・形が違う) ときはアカウント表示を出さないだけで、同意の画面はそのまま出る", async () => {
    const noCookie = harness(() => json(200, E1_BODY), { kratosPublicUrl: KRATOS });
    expect(await (await noCookie.handler(getRequest("c"))).text()).not.toContain("nav-user\"");
    expect(noCookie.calls.some((call) => call.url.startsWith(KRATOS))).toBe(false);
    for (const failing of [json(401, {}), json(200, { identity: { traits: {} } }), json(500, {})]) {
      const { handler } = harness((call) => (call.url.startsWith(KRATOS) ? failing.clone() : json(200, E1_BODY)), { kratosPublicUrl: KRATOS });
      const html = await (await handler(getRequest("c", { cookie: "ory_kratos_session=S1" }))).text();
      expect(html).toContain(T.connectTitle);
      expect(html).not.toContain('<span class="nav-user">');
    }
  });

  test("通常の同意 (show_consent) では whoami を呼ばない", async () => {
    const { calls, handler } = harness(() => json(200, { consent_challenge: "c", client_name: "X", requested_scope: ["openid"] }), { kratosPublicUrl: KRATOS });
    await handler(getRequest("c", { cookie: "ory_kratos_session=S1" }));
    expect(calls.some((call) => call.url.startsWith(KRATOS))).toBe(false);
  });
});

describe("連携同意は emumet-web が明示的に有効にしたときだけ (booskiff などの既定のハンドラーは従来どおり)", () => {
  function legacy(responder: Responder) {
    const calls: Call[] = [];
    const fetchFn: FetchFn = async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: undefined });
      return responder(calls[calls.length - 1] as Call, calls.length);
    };
    return { calls, handler: createConsentHandler({ emumetApiUrl: API, appOrigin: APP, fetch: fetchFn, kratosPublicUrl: KRATOS, instanceHost: "emumet.example" }) };
  }
  const SHOW_CONSENT = { action: "show_consent", consent_challenge: "c", client_name: "X", requested_scope: ["openid"] };

  test("通常の同意 GET に Kratos セッション cookie を付けず、whoami も呼ばない (従来の送信と同じ)", async () => {
    const { calls, handler } = legacy(() => json(200, SHOW_CONSENT));
    const response = await handler(getRequest("c", { cookie: "ory_kratos_session=S1; booskiff_session=B" }));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('action="/oauth2/consent"');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers["Cookie"]).toBeUndefined();
    expect(Object.keys(calls[0]?.headers ?? {})).toEqual([]);
  });

  test("link 用の応答は画面にせず (従来どおり 502)、POST /oauth2/consent/link も処理しない", async () => {
    const link = legacy(() => json(200, body(E1)));
    expect((await link.handler(getRequest("c", { cookie: "ory_kratos_session=S1" }))).status).toBe(502);
    const expired = legacy(() => problem(410, "consent_expired", { return_origin: "https://shuttle-a.example" }));
    expect((await expired.handler(getRequest("c", { cookie: "ory_kratos_session=S1" }))).status).toBe(502);
    const post = legacy(() => json(200, { redirect_to: REDIRECT, mode: "new" }));
    const response = await post.handler(postRequest([["consent_challenge", "c"], ["submission_id", "submission00000001"], ["profile_id", "p"], ["decision", "allow"]], { cookie: "ory_kratos_session=S1" }));
    // link 用の経路には入らず、従来どおり通常の同意 POST として扱う (link 用の URL を Emumet へ呼ばない)
    expect(post.calls.map((call) => call.url)).toEqual([`${API}/oauth2/consent`]);
    expect(post.calls[0]?.headers["Cookie"]).toBeUndefined();
    expect(response.status).toBe(502);
  });
});

describe("Kratos セッション cookie の転送 (U1 との接続前提)", () => {
  test("GET と POST で ory_kratos_session だけを転送する (アプリの cookie と他の Kratos cookie は転送しない)", async () => {
    const { calls, handler } = scripted([E3_GET], [SUCCESS("skip")]);
    const cookie = "ratcap_session=secret; ory_kratos_session=KS; ory_kratos_csrf_token_x=c";
    const html = await (await handler(getRequest("ch_E3", { cookie }))).text();
    await handler(postRequest(browserSubmit(html), { cookie }));
    expect(calls[0]?.headers["Cookie"]).toBe("ory_kratos_session=KS");
    expect(calls[1]?.headers["Cookie"]).toBe("ory_kratos_session=KS");
    expect(calls[1]?.headers["Content-Type"]).toBe("application/json");
  });

  test("cookie がない・重複 (cookie tossing)・空のときは転送しない", () => {
    const request = (cookie?: string) => new Request(APP, cookie === undefined ? {} : { headers: { cookie } });
    expect(kratosSessionCookie(request())).toBeNull();
    expect(kratosSessionCookie(request("ory_kratos_session=a; ory_kratos_session=b"))).toBeNull();
    expect(kratosSessionCookie(request("ory_kratos_session="))).toBeNull();
    expect(kratosSessionCookie(request("x=1; ory_kratos_session=a=b=="))).toBe("ory_kratos_session=a=b==");
  });

  test("通常の同意 POST (/oauth2/consent) は従来どおり cookie を転送しない", async () => {
    const { calls, handler } = harness(() => new Response(null, { status: 302, headers: { Location: "http://client.test/ok" } }));
    const form = new URLSearchParams({ consent_challenge: "c1", decision: "deny" });
    await handler(new Request(`${APP}/oauth2/consent`, { method: "POST", headers: { origin: APP, cookie: "ory_kratos_session=KS" }, body: form }));
    expect(calls[0]?.headers["Cookie"]).toBeUndefined();
  });
});

describe("return_to (LW-04・C-05): 同意の URL だけ", () => {
  const long = "A".repeat(1500);
  test("許可する例", () => {
    for (const value of ["/oauth2/consent?consent_challenge=abc", "/oauth2/consent?consent_challenge=A-b_c=d", `/oauth2/consent?consent_challenge=${long}`]) {
      expect(CONSENT_RETURN_TO_PATTERN.test(value)).toBe(true);
    }
  });
  test("負例: 同意の URL でない値・別 origin・外部 URL・文字種の違反・余分なクエリ", () => {
    for (const value of [
      "/", "/accounts/new", "/oauth2/consent", "/oauth2/consent?consent_challenge=", "https://evil.example/oauth2/consent?consent_challenge=abc",
      "//evil.example/oauth2/consent?consent_challenge=abc", "/oauth2/consent?consent_challenge=abc&x=1", "/oauth2/consent?consent_challenge=a b",
      "/oauth2/consent?consent_challenge=a%2Fb", "/oauth2/consent?consent_challenge=abc#x", "/oauth2/consent?consent_challenge=abc\n", "javascript:alert(1)",
      "/oauth2/consent/link?consent_challenge=abc",
    ]) {
      expect(CONSENT_RETURN_TO_PATTERN.test(value)).toBe(false);
    }
  });
});

describe("生成する return_to (「Profile を作成」「別のアカウントでログイン」) が emumet-web の検査を通る (LW-04・C-05)", () => {
  function hrefsOf(html: string): string[] {
    return [...html.matchAll(/href="([^"]*return_to=[^"]*)"/g)].map((match) => unescapeHtml(match[1] as string));
  }

  async function switchTarget(challenge: string): Promise<string> {
    const request = new Request(`${APP}/oauth2/consent/switch`, {
      method: "POST",
      headers: { origin: APP },
      body: new URLSearchParams({ consent_challenge: challenge }),
    });
    const response = await harness(() => json(200, body(E1))).handler(request);
    expect(response.status).toBe(303);
    return response.headers.get("location") ?? "";
  }

  test("= を含む challenge (Hydra で観測済み) でも、外側の return_to をデコードした値が検査の正規表現に通る (Profile を作成のリンクと、切替の戻り先)", async () => {
    for (const challenge of ["abc=", "A-b_c=d==", "x".repeat(1400) + "=="]) {
      const html = await (await harness(() => json(200, { ...body(E1), groups: [] })).handler(getRequest(challenge))).text();
      const links = hrefsOf(html);
      expect(links.length).toBeGreaterThanOrEqual(1);
      for (const link of links) {
        const url = new URL(link);
        const returnTo = url.searchParams.get("return_to") ?? "";
        expect(CONSENT_RETURN_TO_PATTERN.test(returnTo), `${challenge.slice(0, 20)}: ${returnTo.slice(0, 60)}`).toBe(true);
        expect(returnTo).toBe(`/oauth2/consent?consent_challenge=${challenge}`);
      }
      const target = new URL(await switchTarget(challenge), APP);
      expect(target.pathname).toBe("/login");
      const returnTo = target.searchParams.get("return_to") ?? "";
      expect(CONSENT_RETURN_TO_PATTERN.test(returnTo), `${challenge.slice(0, 20)}: ${returnTo.slice(0, 60)}`).toBe(true);
      expect(returnTo).toBe(`/oauth2/consent?consent_challenge=${challenge}`);
    }
  });

  test("Profile を作成のリンクと切替の戻り先の両方を検査する。検査に通らない challenge では return_to を付けない", async () => {
    const ok = await (await harness(() => json(200, { ...body(E1), groups: [] })).handler(getRequest("abc="))).text();
    expect(ok).toContain(`${APP}/accounts/new?return_to=${encodeURIComponent("/oauth2/consent?consent_challenge=abc=")}`);
    expect(await switchTarget("abc=")).toBe(`/login?return_to=${encodeURIComponent("/oauth2/consent?consent_challenge=abc=")}`);
    const odd = await (await harness(() => json(200, { ...body(E1), groups: [] })).handler(getRequest("a b&x=1"))).text();
    expect(odd).toContain(`href="${APP}/accounts/new"`);
    expect(odd).not.toContain("return_to=");
    expect(await switchTarget("a b&x=1")).toBe("/login");
  });
});

describe("return_to の検査は emumet-web (PureScript) と BFF (TypeScript) で同じ", () => {
  test("ReturnTo.purs の正規表現が CONSENT_RETURN_TO_PATTERN と一致する (片方だけ変わると生成したリンクが拒否される)", async () => {
    const source = await Bun.file(new URL("../../apps/emumet-web/src/App/ReturnTo.purs", import.meta.url)).text();
    const literal = source.match(/unsafeRegex "([^"]+)" noFlags/)?.[1] ?? "";
    const pureScript = literal.replace(/\\\\/g, "\\");
    expect(pureScript.length).toBeGreaterThan(0);
    expect(pureScript).toBe(CONSENT_RETURN_TO_PATTERN.source.replace(/\\\//g, "/"));
  });
});

describe("成功画面の acct (モック v7 と同じ @username@host)", () => {
  test("公開ホストがあれば成功画面にも付き、無ければ @username だけ", async () => {
    for (const [host, expected] of [["emumet.example", "@alice@emumet.example → Shuttle A"], [undefined, "@alice → Shuttle A"]] as const) {
      const { handler } = harness((call) => (call.method === "GET" ? json(200, body(E1)) : json(200, { redirect_to: REDIRECT, mode: "new" })), host === undefined ? {} : { instanceHost: host });
      const html = await (await handler(getRequest("c"))).text();
      const done = await (await handler(postRequest(browserSubmit(html)))).text();
      expect(done).toContain(expected);
    }
  });
});

describe("非公開トグルの文言は翻訳表の 1 か所だけ (C-12)", () => {
  test("ソースにリテラルが 1 回ずつしか現れない", async () => {
    const root = new URL("../../", import.meta.url).pathname;
    const globs = ["packages/*/src/**/*.ts", "apps/*/bff/**/*.ts", "apps/*/src/**/*.purs", "apps/*/index.ts", "apps/*/visual/**/*.ts"].map((pattern) => new Bun.Glob(pattern));
    const counts = { ja: 0, jaTerm: 0, jaHelp: 0, en: 0, enTerm: 0, enHelp: 0 };
    for (const glob of globs) {
      for await (const path of glob.scan({ cwd: root })) {
        if (path.includes("node_modules")) continue;
        const source = await Bun.file(`${root}${path}`).text();
        counts.ja += source.split(`includePrivate: "${T.includePrivate}"`).length - 1;
        counts.jaTerm += source.split(`includePrivateTerm: "${T.includePrivateTerm}"`).length - 1;
        counts.jaHelp += source.split(`"${T.includePrivateHelp}"`).length - 1;
        counts.en += source.split(TRANSLATIONS.en.linkConsent.includePrivate).length - 1;
        counts.enTerm += source.split(`includePrivateTerm: "${TRANSLATIONS.en.linkConsent.includePrivateTerm}"`).length - 1;
        counts.enHelp += source.split(TRANSLATIONS.en.linkConsent.includePrivateHelp).length - 1;
      }
    }
    expect(counts).toEqual({ ja: 1, jaTerm: 1, jaHelp: 1, en: 1, enTerm: 1, enHelp: 1 });
  });
});

const unavailable = (id: string): Json => profile(id, { selectable: false, reason: "profile_unavailable", mode: null, collection: null, private_initial: null, selection_token: null });
const BAN_PATH = "m5.6 5.6 12.8 12.8";
const LONG = "Rat Town Community Bulletin Board and Archive Service";
const CLOCK_PATH = "M12 7v5l3 2";
const UNDO_PATH = "M9 14 4 9l5-5";

function withClientName(entries: [string, string][], name: string): [string, string][] {
  return entries.map(([key, value]) => [key, key === "client_name" ? name : value]);
}

/** 結果カードの中身 (`.result`) だけを取り出す。 */
function cardOf(html: string): string {
  const start = html.indexOf('<div class="surface card result">');
  if (start < 0) throw new Error("result card not found");
  return html.slice(start, html.indexOf("</div></div>", html.lastIndexOf('<div class="btnrow')) + "</div></div>".length);
}

function backOf(card: string): { readonly href: string; readonly label: string } | null {
  const match = card.match(/<a class="btn primary" href="([^"]*)">(?:(?!<\/a>)[\s\S])*?<span class="bl">([^<]*)<\/span><\/a>/);
  return match === null ? null : { href: unescapeHtml(match[1] as string), label: unescapeHtml(match[2] as string) };
}

const HOME_ICON = `<a class="btn outline icon" href="${APP}/" aria-label="${T.home}" title="${T.home}">`;
const HOME_PRIMARY = new RegExp(`<a class="btn primary" href="${APP}/" aria-label="${T.home}"><svg[^>]*>[\\s\\S]*?</svg>${T.homeShort}</a>`);

describe("選べない理由の 2 種 (T1・T2。X-1・MX-C14)", () => {
  test("T1 畳まない行: org_role は補足を内側に持つ button。profile_unavailable は補足も操作もない span", async () => {
    const html = await show(withProfiles(E1, [personal([profile("a"), unavailable("u1")]), organization("Org", "member", [blocked("o1")])]));
    expect(controlsOf(formOf(html)).filter((control) => control.type === "radio" && control.disabled)).toHaveLength(2);
    const lock = html.match(/<button type="button" class="why tap"[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(lock).toHaveLength(1);
    expect(lock[0]).toContain('data-toggle="why-2"');
    expect(lock[0]).toContain('aria-expanded="false" aria-controls="why-2"');
    expect(lock[0]).toContain(`<span>${T.noPermission}</span><span class="whymore" id="why-2" hidden>${T.ownerAdminOnly}</span>`);
    expect(lock[0]).not.toContain(BAN_PATH);
    expect(html).not.toContain('role="status"');
    const banned = html.match(/<span class="why"><svg[^>]*>(?:(?!<\/span>)[\s\S])*?<\/svg><span>[^<]*<\/span><\/span>/g) ?? [];
    expect(banned).toHaveLength(1);
    expect(banned[0]).toContain(BAN_PATH);
    expect(banned[0]).toContain(`<span>${T.profileUnavailable}</span>`);
    expect(html).not.toContain('data-toggle="why-1"');
    expect(html).not.toContain('<span class="why" style=');
  });

  test("T2 畳み一覧: 理由ごとのチップ (0 件の理由は出さない・title なし)。開いた一覧の行は静的な表示で、操作を持たない", async () => {
    const five = [1, 2, 3, 4, 5].map((n) => profile(`p${n}`));
    const folded = await show(withProfiles(E1, [personal(five), organization("Org", "member", [blocked("o1"), blocked("o2")]), organization("Org2", "member", [unavailable("u1")])]));
    const head = folded.slice(folded.indexOf('class="notehead"'), folded.indexOf("</button>", folded.indexOf('class="notehead"')));
    expect(head).not.toMatch(/\stitle="/);
    const chips = [...head.matchAll(/<span class="chip flat"><svg[^>]*aria-label="([^"]*)"[^>]*>[\s\S]*?<\/svg>(\d+)<\/span>/g)].map((match) => [match[1], Number(match[2])]);
    expect(chips).toEqual([[T.noPermission, 2], [T.profileUnavailable, 1]]);
    const list = folded.slice(folded.indexOf('<ul class="hlist"'), folded.indexOf("</ul>", folded.indexOf('<ul class="hlist"')));
    expect(list).not.toContain("<button");
    expect(list).not.toContain("tap");
    expect(list).not.toContain("aria-expanded");
    expect(list).not.toContain("data-toggle");
    expect(list.match(/<span class="why">/g)).toHaveLength(3);
    expect(list.split(T.ownerAdminOnly)).toHaveLength(3);
    expect(list.split(T.profileUnavailable)).toHaveLength(2);
    expect(list.split(BAN_PATH)).toHaveLength(2);

    const onlyRole = await show(withProfiles(E1, [personal(five), organization("Org", "member", [blocked("o1")])]));
    const roleHead = onlyRole.slice(onlyRole.indexOf('class="notehead"'), onlyRole.indexOf("</button>", onlyRole.indexOf('class="notehead"')));
    expect(roleHead.match(/<span class="chip flat">/g)).toHaveLength(1);
    expect(roleHead).not.toContain(BAN_PATH);
  });

  test("T3 選べる Profile がない (0 件・全件選べない・6 件以上でも): 戻るアイコンと無効な「次へ」。lc-continue はなく、押せる <a> は「作成」だけ", async () => {
    const blockedMany = withProfiles(E1, [personal([unavailable("u1")]), organization("Org", "member", [blocked("o1"), blocked("o2"), blocked("o3"), blocked("o4"), blocked("o5")])]);
    for (const groups of [[], [organization("Org", "member", [blocked("o1")])], (blockedMany["groups"] as unknown[])]) {
      const html = await show(withProfiles(E1, groups));
      expect(html).toMatch(/data-go="s1" aria-label="[^"]*" title="[^"]*"><svg/);
      expect(html).toContain('id="lc-next" data-go="s3" disabled');
      expect(html).not.toContain('id="lc-continue"');
      expect(html.match(/<a\b/g)).toHaveLength(1);
      expect(html).toContain(T.createProfile);
    }
  });
});

describe("受け取りの行 (T4・T11。X-3・MX-C5)", () => {
  test("T4 構造: label の中に button がなく、語・説明・スイッチが対応する。<details> はコレクションだけ", async () => {
    const html = await show(body(E1));
    const confirm = html.slice(html.indexOf('data-step="s3-0"'));
    expect(confirm).toContain('<button type="button" class="term" data-term aria-expanded="false" aria-controls="pv-tip-0">');
    expect(confirm.slice(0, confirm.indexOf("<script>"))).not.toContain("aria-describedby");
    expect(confirm).toContain(`${T.includePrivateOptional}</span></div><div class="tip" id="pv-tip-0" role="tooltip" hidden>${T.includePrivateHelp}</div>`);
    expect(confirm).toContain('<input type="checkbox" id="pv-sw-0" name="ip:p_E1" value="1" checked aria-label=');
    expect(confirm).toContain(`aria-label="${PRIVATE_LABEL} (${T.includePrivateOptional})"`);
    expect(confirm).not.toContain('<label class="subopt"');
    expect(html).not.toMatch(/<label\b[^>]*>(?:(?!<\/label>)[\s\S])*<button/);
    const tw = confirm.match(/<span class="tw">[\s\S]*?<\/span><span class="muted small">/)?.[0] ?? "";
    expect(tw).toContain(`>${T.includePrivateTerm}</button>`);
    expect(tw).toContain(`<label for="pv-sw-0">${T.includePrivate.split("{term}")[1]}</label>`);
    const icons = confirm.match(/<span class="ic2">[\s\S]*?<\/span><span class="tw">/)?.[0] ?? "";
    expect(icons).toContain(`aria-label="DM"`);
    expect(icons).toContain(`aria-label="${T.followersOnly}"`);
    expect(icons).not.toContain("tabindex");
    expect(confirm.match(/<details\b/g)).toHaveLength(1);
    expect(confirm).not.toContain(T.details + T.includePrivateHelp);
  });

  test("T4 複数の確認画面で id が重ならない。en でも同じ構造 (語の前後の label が空白を保つ)", async () => {
    const data = withProfiles(E1, [personal([profile("a"), profile("b")]), organization("Org", "owner", [profile("c")])]);
    const html = await show(data);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const index of [0, 1, 2]) expect(html).toContain(`id="pv-tip-${index}"`);

    const { handler } = harness(() => json(200, body(E1)));
    const en = await (await handler(getRequest("c", { "accept-language": "en" }))).text();
    const E = TRANSLATIONS.en.linkConsent;
    const [before, after] = E.includePrivate.split("{term}") as [string, string];
    expect(en).toContain(`<label for="pv-sw-0">${before}</label><span class="termwrap"><button type="button" class="term" data-term aria-expanded="false" aria-controls="pv-tip-0">${E.includePrivateTerm}</button></span><label for="pv-sw-0">${after}</label>`);
    expect(en).toContain(`role="tooltip" hidden>${E.includePrivateHelp}</div>`);
    expect(en).toContain(`aria-label="${formatText(E.includePrivate, { term: E.includePrivateTerm })} (${E.includePrivateOptional})"`);
  });

  test("T11 スイッチの値は POST に反映される (E1 は new: オフで false・オンで true。E5 の required は既存の試験)", async () => {
    for (const [toggle, expected] of [[false, false], [true, true]] as const) {
      const { calls, handler } = scripted([E1_GET], [SUCCESS("new")]);
      const html = await open(handler);
      await handler(postRequest(browserSubmit(html, { toggle: { "ip:p_E1": toggle } })));
      expect(calls[1]?.body?.["include_private"]).toBe(expected);
    }
  });
});

describe("結果カードの戻り先 (T5〜T9。X-4・X-5・MX-C2)", () => {
  const ORIGIN = "https://shuttle-a.example";

  test("T5 期限切れ: GET は名前なし (元のサイト)、POST はフォームの名前。origin がなければホームだけの主ボタン", async () => {
    const fromGet = harness(() => problem(410, "consent_expired", { return_origin: ORIGIN }));
    const card = cardOf(await (await fromGet.handler(getRequest("c"))).text());
    expect(card).toContain(`<h1 class="title">${T.expiredTitle}</h1>`);
    expect(card).toContain(`<div class="small sec">${withPlace(T.expiredBody, null)}</div>`);
    expect(backOf(card)).toEqual({ href: ORIGIN, label: withPlace(T.backToClient, null) });
    expect(card).toContain(HOME_ICON);
    expect(card).toContain(CLOCK_PATH);
    expect(card).not.toMatch(HOME_PRIMARY);

    for (const [returnOrigin, name] of [[ORIGIN, "Shuttle A"], [null, "Shuttle A"]] as const) {
      const post = scripted([E1_GET], [problem(410, "consent_expired", { return_origin: returnOrigin })]);
      const html = cardOf(await (await post.handler(postRequest(browserSubmit(await open(post.handler))))).text());
      expect(html).toContain(`<div class="small sec">${withPlace(T.expiredBody, name)}</div>`);
      if (returnOrigin === null) {
        expect(html).toMatch(HOME_PRIMARY);
        expect(html).not.toContain(HOME_ICON);
        expect(backOf(html)).toBeNull();
      } else {
        expect(backOf(html)).toEqual({ href: ORIGIN, label: withPlace(T.backToClient, name) });
        expect(html).toContain(HOME_ICON);
      }
    }
  });

  test("T5 失敗: GET (名前なし)・POST (名前あり)。どちらもホームだけの主ボタン", async () => {
    const fromGet = harness(() => problem(403, "not_permitted"));
    const get = cardOf(await (await fromGet.handler(getRequest("c"))).text());
    expect(get).toContain(`<div class="small sec">${withPlace(T.failBody, null)}</div>`);
    expect(get).toMatch(HOME_PRIMARY);
    expect(get).not.toContain('<span class="bl">');
    const post = scripted([E1_GET], [problem(422, "profile_unavailable")]);
    const card = cardOf(await (await post.handler(postRequest(browserSubmit(await open(post.handler))))).text());
    expect(card).toContain(`<div class="small sec">${withPlace(T.failBody, "Shuttle A")}</div>`);
    expect(card).toMatch(HOME_PRIMARY);
  });

  test("T5 やり直し案内 (410 restart): 名前あり・再開からの名前なし × origin あり・なし。丸は undo", async () => {
    for (const returnOrigin of [ORIGIN, null]) {
      const named = scripted([E1_GET], [problem(410, "consent_restart_required", { return_origin: returnOrigin })]);
      const card = cardOf(await (await named.handler(postRequest(browserSubmit(await open(named.handler))))).text());
      expect(card).toContain(`<h1 class="title">${withPlace(T.restartTitle, "Shuttle A")}</h1>`);
      expect(card).toContain(`<div class="small sec">${T.restartBody}</div>`);
      expect(card).toContain(UNDO_PATH);
      expect(card).not.toContain(CLOCK_PATH);

      const resumed = scripted([{ type: "link_consent_committed", profile_name: "Alice", include_private: true, resume_token: "rt_1" }], [problem(410, "consent_restart_required", { return_origin: returnOrigin })]);
      const committed = await (await resumed.handler(getRequest("ch_E10"))).text();
      const unnamed = cardOf(await (await resumed.handler(postRequest(browserSubmit(committed)))).text());
      expect(unnamed).toContain(`<h1 class="title">${withPlace(T.restartTitle, null)}</h1>`);
      for (const view of [card, unnamed]) {
        if (returnOrigin === null) {
          expect(view).toMatch(HOME_PRIMARY);
          expect(backOf(view)).toBeNull();
        } else {
          expect(view).toContain(HOME_ICON);
          expect(backOf(view)?.href).toBe(ORIGIN);
        }
      }
      expect(backOf(unnamed)?.label ?? withPlace(T.backToClient, null)).toBe(withPlace(T.backToClient, null));
    }
  });

  test("T5 成功・中止: 名前があればサービス名、なければ元のサイト。href は応答の redirect_to だけ", async () => {
    const success = scripted([E1_GET], [SUCCESS("new")]);
    const ok = cardOf(await (await success.handler(postRequest(browserSubmit(await open(success.handler))))).text());
    expect(backOf(ok)).toEqual({ href: REDIRECT, label: withPlace(T.backToClient, "Shuttle A") });
    const deny = scripted([E1_GET], [SUCCESS("new")]);
    const denied = cardOf(await (await deny.handler(postRequest(browserSubmit(await open(deny.handler), { decision: "deny" })))).text());
    expect(backOf(denied)).toEqual({ href: "http://client.test/denied?error=access_denied", label: withPlace(T.backToClient, "Shuttle A") });
    const resumed = scripted([{ type: "link_consent_committed", profile_name: "Alice", include_private: true, resume_token: "rt_1" }], [SUCCESS("new")]);
    const committed = await (await resumed.handler(getRequest("ch_E10"))).text();
    const unnamed = cardOf(await (await resumed.handler(postRequest(browserSubmit(committed)))).text());
    expect(backOf(unnamed)).toEqual({ href: REDIRECT, label: withPlace(T.backToClient, null) });
    expect(unnamed).toContain(T.returning);
  });

  test("T6 確定済み: 見出し・説明 (名前)・主ボタンの再試行だけ", async () => {
    const committed = problem(409, "consent_committed", { profile_name: "Alice", include_private: true, resume_token: "rt_2" });
    const { handler } = scripted([E1_GET], [committed]);
    const card = cardOf(await (await handler(postRequest(browserSubmit(await open(handler))))).text());
    expect(card).toContain(`<h1 class="title">${T.committedTitle}</h1>`);
    expect(card).toContain(`<div class="small sec">${formatText(T.committedBody, { name: "Alice" })}</div>`);
    expect(card.match(/<div class="btnrow stack"><button type="submit" class="btn primary" name="decision" value="allow">/g)).toHaveLength(1);
    expect(card.match(/<button\b/g)).toHaveLength(1);
    expect(card).not.toContain("<a ");
    expect(card).not.toContain("btn outline sm");
  });

  test("T7 障害・一覧なし (renderRetry): h1 が outageBanner、主ボタンの再試行、hidden は同じ提出 ID・本文のまま (C-15)", async () => {
    const { calls, handler } = scripted([E1_GET], [problem(503, "unavailable"), SUCCESS("new")]);
    const entries = browserSubmit(await open(handler));
    const withoutList = entries.filter(([name]) => name !== "list_data");
    const card = cardOf(await (await handler(postRequest(withoutList))).text());
    expect(card).toContain(`<h1 class="title">${T.outageBanner}</h1>`);
    expect(card).not.toContain('role="alert"');
    expect(card).toContain('<div class="btnrow stack"><button type="submit" class="btn primary" name="decision" value="allow">');
    await handler(postRequest(browserSubmit(`<form>${card.slice(card.indexOf("<form"), card.indexOf("</form>") + 7)}</form>`)));
    expect(calls[2]?.body).toEqual(calls[1]?.body);
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(1);
  });

  test("T8 長い名前: 全文が DOM にあり .bl で包まれる。<b> を含む名前はどこでもエスケープされ、偽造した名前は href を変えない", async () => {
    for (const name of [LONG, "<b>x</b>"]) {
      const named = scripted([E1_GET], [problem(410, "consent_expired", { return_origin: ORIGIN }), problem(410, "consent_restart_required", { return_origin: ORIGIN }), problem(422, "profile_unavailable")]);
      const base = browserSubmit(await open(named.handler));
      const results = [
        cardOf(await (await named.handler(postRequest(withClientName(base, name)))).text()),
        cardOf(await (await named.handler(postRequest(withClientName(base, name)))).text()),
        cardOf(await (await named.handler(postRequest(withClientName(base, name)))).text()),
      ];
      for (const card of results.slice(0, 2)) {
        expect(card).toContain(`<span class="bl">${Bun.escapeHTML(withPlace(T.backToClient, name))}</span>`);
        expect(backOf(card)?.href).toBe(ORIGIN);
      }
      expect(results[0]).toContain(`<div class="small sec">${Bun.escapeHTML(withPlace(T.expiredBody, name))}</div>`);
      expect(results[1]).toContain(`<h1 class="title">${Bun.escapeHTML(withPlace(T.restartTitle, name))}</h1>`);
      expect(results[2]).toContain(`<div class="small sec">${Bun.escapeHTML(withPlace(T.failBody, name))}</div>`);
      if (name.includes("<")) for (const card of results) expect(card).not.toContain("<b>x</b>");
    }
  });

  test("T9 再開したあとの成功に acct は出ない (GET から再開しても同じ)", async () => {
    const committed = problem(409, "consent_committed", { profile_name: "Alice", include_private: true, resume_token: "rt_2" });
    const { handler } = scripted([E1_GET], [committed, SUCCESS("new")]);
    const card = await (await handler(postRequest(browserSubmit(await open(handler))))).text();
    const resumed = cardOf(await (await handler(postRequest(browserSubmit(card)))).text());
    expect(resumed).toContain(`<h1 class="title">${T.okTitle}</h1>`);
    expect(resumed).not.toContain("mono");
    expect(resumed).not.toContain("@alice");
    expect(backOf(resumed)?.label).toBe(withPlace(T.backToClient, "Shuttle A"));
  });
});

describe("title 属性 (T12。U-2 a: 畳み一覧のチップだけ外し、DM を含む残りの 12 か所は残す)", () => {
  const re = (template: string): RegExp => new RegExp(`^${template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{\w+\\\}/g, ".+")}$`);
  const exact = (value: string): RegExp => new RegExp(`^${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  type Rule = { readonly name: string; readonly match: (tag: string, attrs: Record<string, string | true>, cls: string[]) => boolean; readonly title: RegExp };
  const RULES: Rule[] = [
    { name: ".xbtn", match: (tag, _a, cls) => tag === "button" && cls.includes("xbtn"), title: exact(T.cancel) },
    { name: ".sealbtn", match: (tag, _a, cls) => tag === "button" && cls.includes("sealbtn"), title: exact(T.officialLabel) },
    { name: ".chip.ok", match: (tag, _a, cls) => tag === "span" && cls.includes("chip") && cls.includes("ok"), title: re(T.linkedSameTitle) },
    { name: ".chip.lnk", match: (tag, _a, cls) => tag === "span" && cls.includes("chip") && cls.includes("lnk"), title: re(T.linkedOtherTitle) },
    { name: ".grp-h .chip.flat", match: (tag, _a, cls) => tag === "span" && cls.includes("chip") && cls.includes("flat"), title: exact(T.roleTitle) },
    { name: "戻る (icon)", match: (tag, a, cls) => tag === "button" && cls.includes("icon") && (a["data-go"] === "s1" || a["data-go"] === "s2"), title: exact(T.back) },
    { name: ".ibtn", match: (tag, _a, cls) => tag === "button" && cls.includes("ibtn"), title: exact(T.switchAccount) },
    { name: ".ic2 の DM の包み", match: (tag, a) => tag === "span" && typeof a["style"] === "string" && a["style"].includes("inline-flex"), title: exact("DM") },
    { name: ".req", match: (tag, _a, cls) => tag === "span" && cls.includes("req"), title: exact(T.requiredMark) },
    { name: "ホームのアイコン", match: (tag, _a, cls) => tag === "a" && cls.includes("icon") && cls.includes("outline"), title: exact(T.home) },
  ];

  async function corpus(): Promise<string[]> {
    const official = { ...body(E1), client: { ...(body(E1)["client"] as Json), official: true, name: "Rat Town" } };
    const five = [1, 2, 3, 4, 5].map((n) => profile(`p${n}`));
    const pages = [body(E1), official, body(E2), body(E3), body(E4), body(E5), body(E6), body(E7)].map((data) => show(data));
    pages.push(show(withProfiles(E1, [personal(five), organization("Org", "member", [blocked("o1"), unavailable("u1")])])));
    pages.push(show(withProfiles(E1, [organization("Org", "owner", [profile("o")]), personal([profile("a")])])));
    pages.push(show(withProfiles(E1, [organization("Org", "member", [blocked("o1")])])));
    pages.push(show(withProfiles(E1, [])));
    pages.push(show(withProfiles(E1, [personal([profile("a")])], false)));
    const html: string[] = await Promise.all(pages);
    const origin = "https://shuttle-a.example";
    const posts: Response[][] = [
      [SUCCESS("new")], [SUCCESS("skip")], [problem(410, "consent_expired", { return_origin: origin })], [problem(410, "consent_expired", { return_origin: null })],
      [problem(410, "consent_restart_required", { return_origin: origin })], [problem(410, "consent_restart_required", { return_origin: null })],
      [problem(422, "profile_unavailable")], [problem(409, "consent_committed", { profile_name: "Alice", include_private: true, resume_token: "rt_2" })],
      [problem(503, "unavailable")],
    ];
    for (const responses of posts) {
      const { handler } = scripted([official], responses);
      const entries = browserSubmit(await open(handler));
      html.push(await (await handler(postRequest(entries))).text());
      html.push(await (await handler(postRequest(entries.filter(([name]) => name !== "list_data")))).text());
    }
    const deny = scripted([E1_GET], [SUCCESS("new")]);
    html.push(await (await deny.handler(postRequest(browserSubmit(await open(deny.handler), { decision: "deny" })))).text());
    for (const response of [problem(410, "consent_expired", { return_origin: origin }), problem(403, "not_permitted"), json(200, { type: "link_consent_committed", profile_name: "Alice", include_private: true, resume_token: "rt_1" })]) {
      html.push(await (await harness(() => response.clone()).handler(getRequest("c"))).text());
    }
    return html;
  }

  test("title を持つ要素はすべて表の値で、表のどの要素も実在する (svg の <title> は数えない)", async () => {
    const hits = new Map<string, number>();
    for (const html of await corpus()) {
      for (const match of html.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
        const tag = match[1] as string;
        const attrs = attributesOf(`<${tag}${match[2] as string}>`);
        if (typeof attrs["title"] !== "string") continue;
        const cls = String(attrs["class"] ?? "").split(/\s+/).filter(Boolean);
        const rule = RULES.find((candidate) => candidate.match(tag, attrs, cls));
        expect(rule === undefined ? `<${tag} class="${cls.join(" ")}" title="${attrs["title"]}">` : "").toBe("");
        if (rule === undefined) continue;
        expect(rule.title.test(attrs["title"])).toBe(true);
        hits.set(rule.name, (hits.get(rule.name) ?? 0) + 1);
      }
    }
    for (const rule of RULES) expect(hits.get(rule.name) ?? 0).toBeGreaterThan(0);
  });

  test("title を持たない要素: 畳み一覧のチップ・語・説明・理由・スイッチ・label・次へ・続ける・結果の主ボタン・開いた一覧の行", async () => {
    const html = (await corpus()).join("\n");
    const titled = (selector: RegExp): boolean => [...html.matchAll(selector)].some((match) => /\stitle="/.test(match[0].slice(0, match[0].indexOf(">") + 1)));
    for (const selector of [
      /<button[^>]*class="notehead"[\s\S]*?<\/button>/g,
      /<button[^>]*class="term"[^>]*>/g,
      /<div class="tip"[^>]*>/g,
      /<(?:span|button) class="why[^"]*"[^>]*>/g,
      /<span class="whymore"[^>]*>/g,
      /<div class="subopt"[^>]*>/g,
      /<input type="checkbox"[^>]*>/g,
      /<label for="pv-sw-[^"]*"[^>]*>/g,
      /<button[^>]*id="lc-next"[^>]*>/g,
      /<button[^>]*id="lc-continue"[^>]*>/g,
      /<a class="btn primary"[^>]*>/g,
      /<button type="submit" class="btn primary"[^>]*>/g,
    ]) expect(titled(selector)).toBe(false);
    const lists = [...html.matchAll(/<ul class="hlist"[\s\S]*?<\/ul>/g)].map((match) => match[0]);
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) expect(list).not.toMatch(/\stitle="/);
  });
});
