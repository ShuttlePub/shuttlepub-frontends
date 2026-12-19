import { describe, expect, test } from "bun:test";
import { CONSENT_RETURN_TO_PATTERN, TRANSLATIONS, formatText } from "@shuttlepub/auth-core";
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
    expect(confirm).toContain(T.includePrivate);
    expect(confirm).toContain(T.includePrivateHelp);
    expect(controlsOf(formOf(html)).find((control) => control.name === "ip:p_E1")?.checked).toBe(true);
    expect(html).not.toContain("<img");
  });

  test("requested.private が false なら非公開トグルを出さず、include_private=false を送る", async () => {
    const data = withProfiles(E1, [personal([profileOf(E1)])], false);
    const { calls, handler } = harness((call) => (call.method === "GET" ? json(200, data) : json(200, { redirect_to: REDIRECT, mode: "new" })));
    const html = await (await handler(getRequest("ch_E1"))).text();
    expect(html).not.toContain(T.includePrivate);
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
    expect(html).not.toContain(T.includePrivate);
  });

  test("E7: Member の行は選べず、🔒 権限なしをタップで「Owner/Admin のみ」(aria 付き)", async () => {
    const html = await show(body(E7));
    expect(checkedProfile(html)).toBe("p_E7_personal");
    const disabled = controlsOf(formOf(html)).filter((control) => control.type === "radio" && control.disabled);
    expect(disabled).toHaveLength(1);
    expect(html).toMatch(/<button type="button" class="why" data-toggle="why-1" aria-expanded="false" aria-controls="why-1">/);
    expect(html).toContain(`<span class="whymore" id="why-1" role="status" hidden>${T.ownerAdminOnly}</span>`);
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
      expect(html).not.toContain('id="lc-next"');
      expect(html).not.toContain('id="lc-continue"');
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
      expect(card).not.toContain(T.restartTitle);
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
    expect(html).toContain(T.restartTitle);
    expect(html).toContain('href="https://shuttle-a.example"');
    const outage = scripted([E1_GET], [problem(500, "internal")]);
    expect(await (await outage.handler(postRequest(browserSubmit(await open(outage.handler))))).text()).not.toContain(T.restartTitle);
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
    expect(b).not.toContain(T.backToClient);
    const forged = harness(() => problem(410, "consent_expired", { return_origin: "javascript:alert(1)" }));
    expect(await (await forged.handler(getRequest("c"))).text()).not.toContain(T.backToClient);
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
    const counts = { ja: 0, jaHelp: 0, en: 0, enHelp: 0 };
    for (const glob of globs) {
      for await (const path of glob.scan({ cwd: root })) {
        if (path.includes("node_modules")) continue;
        const source = await Bun.file(`${root}${path}`).text();
        counts.ja += source.split(`includePrivate: "${T.includePrivate}"`).length - 1;
        counts.jaHelp += source.split(`"${T.includePrivateHelp}"`).length - 1;
        counts.en += source.split(TRANSLATIONS.en.linkConsent.includePrivate).length - 1;
        counts.enHelp += source.split(TRANSLATIONS.en.linkConsent.includePrivateHelp).length - 1;
      }
    }
    expect(counts).toEqual({ ja: 1, jaHelp: 1, en: 1, enHelp: 1 });
  });
});
