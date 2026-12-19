// RE-04 (U8): 「別のアカウントでログイン」の BFF (auth-bun)。契約 E11 の「BFF の扱い」を、偽の Emumet・偽の logout で確かめる。
// 世代 (emumet-web の実モード) と Kratos の logout の実装は apps/emumet-web/bff の試験。ここは注入された logout の ok だけを扱う。
import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from "bun:test";
import { TRANSLATIONS, importCookieKey, pkceChallenge, sealWithKey, unsealWithKey } from "@shuttlepub/auth-core";
import { createConsentHandler, type FetchFn, type SwitchAccountConfig, type SwitchLogoutResult } from "./src/index.ts";
import E1 from "./contract/link-consent-api/examples/E1.json";
import E11 from "./contract/link-consent-api/examples/E11.json";

const APP = "http://emumet.test";
const API = "http://emumet-api.test";
const HYDRA = "http://hydra.test";
const T = TRANSLATIONS.ja.linkConsent;
const UI = TRANSLATIONS.ja.ui;
const KEY = await importCookieKey(btoa("0123456789abcdef0123456789abcdef"));
const CHALLENGE = "ch_switch=";
const RESUME = `${HYDRA}/oauth2/auth?client_id=c1&response_type=code&scope=openid&state=st&prompt=login`;
const NOW = 1_800_000_000;
const TICKET_URL = `${API}/oauth2/consent/link/switch/ticket`;
const REDEEM_URL = `${API}/oauth2/consent/link/switch/redeem`;
const GET_URL = `${API}/oauth2/consent?consent_challenge=`;

type Call = { readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: Record<string, unknown> | undefined };
type Responder = (call: Call) => Response | Promise<Response>;

let warn: Mock<typeof console.warn>;
let log: Mock<typeof console.log>;
beforeEach(() => {
  warn = spyOn(console, "warn").mockImplementation(() => {});
  log = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  log.mockRestore();
});

function json(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ code }), { status, headers: { "Content-Type": "application/problem+json" } });
}

const OK_LOGOUT_COOKIES = ["ratcap_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0", "ory_kratos_session=; Path=/; Max-Age=0"];

type Harness = {
  readonly calls: Call[];
  readonly logouts: Request[];
  readonly handler: (request: Request) => Promise<Response>;
};

function harness(responder: Responder, options: { readonly logout?: () => SwitchLogoutResult | Promise<SwitchLogoutResult>; readonly withSwitch?: boolean; readonly secure?: boolean } = {}): Harness {
  const calls: Call[] = [];
  const logouts: Request[] = [];
  const fetchFn: FetchFn = async (input, init) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
    };
    calls.push(call);
    return responder(call);
  };
  const switchAccount: SwitchAccountConfig = {
    logout: async (request) => {
      logouts.push(request);
      return (options.logout ?? (() => ({ ok: true, setCookies: OK_LOGOUT_COOKIES })))();
    },
    hydraPublicUrl: HYDRA,
    secure: options.secure ?? false,
    seal: (value) => sealWithKey(KEY, value),
    unseal: (value) => unsealWithKey(KEY, value),
    now: () => NOW,
  };
  const handler = createConsentHandler({
    emumetApiUrl: API,
    appOrigin: APP,
    linkConsent: true,
    fetch: fetchFn,
    autoReturnDelayMs: null,
    ...(options.withSwitch === false ? {} : { switchAccount }),
  });
  return { calls, logouts, handler };
}

function switchRequest(challenge: string | null = CHALLENGE, headers: Record<string, string> = { origin: APP, cookie: "ory_kratos_session=S_A; ratcap_session=x; app=y" }): Request {
  return new Request(`${APP}/oauth2/consent/switch`, {
    method: "POST",
    headers,
    body: new URLSearchParams(challenge === null ? [] : [["consent_challenge", challenge]]),
  });
}

function getRequest(challenge: string, cookie: string | null): Request {
  return new Request(`${APP}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`, { headers: cookie === null ? {} : { cookie } });
}

async function sealedSwitchCookie(overrides: Record<string, unknown> = {}, challenge = CHALLENGE): Promise<string> {
  return sealWithKey(KEY, { kind: "switch", v: 1, ref: await pkceChallenge(challenge), ticket: "TICKET_1", exp: NOW + 1800, ...overrides });
}

const cookieOf = async (overrides: Record<string, unknown> = {}, challenge = CHALLENGE): Promise<string> =>
  `ory_kratos_session=S_B; ratcap_switch=${await sealedSwitchCookie(overrides, challenge)}`;

function setCookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

const SWITCH_PATH = `/login?return_to=${encodeURIComponent(`/oauth2/consent?consent_challenge=${CHALLENGE}`)}`;
const ticketOk = (): Response => json(200, { type: "link_consent_switch_ticket", switch_ticket: "TICKET_1" });

describe("押したとき (POST /oauth2/consent/switch)。B-S6 / E11 の BFF の扱い", () => {
  test("成功: 発行が 200 で logout が成功 → ログアウトの cookie の削除と ratcap_switch を付けて 303 (戻り先)", async () => {
    const { calls, logouts, handler } = harness(() => ticketOk());
    const response = await handler(switchRequest());
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(SWITCH_PATH);
    // 発行は challenge だけを本文に持ち、Kratos の session cookie だけを転送する (アプリの cookie は渡さない)
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: TICKET_URL, method: "POST", body: { consent_challenge: CHALLENGE }, headers: { Cookie: "ory_kratos_session=S_A" } });
    expect(logouts).toHaveLength(1);
    const cookies = setCookies(response);
    expect(cookies.slice(0, 2)).toEqual(OK_LOGOUT_COOKIES);
    expect(cookies).toHaveLength(3);
    const switchCookie = cookies[2] as string;
    expect(switchCookie).toMatch(/^ratcap_switch=[A-Za-z0-9_-]+; Path=\/oauth2\/consent; HttpOnly; SameSite=Lax; Max-Age=1800$/);
    const sealed = switchCookie.split(";")[0]?.split("=")[1] ?? "";
    expect(await unsealWithKey(KEY, sealed)).toEqual({ kind: "switch", v: 1, ref: await pkceChallenge(CHALLENGE), ticket: "TICKET_1", exp: NOW + 1800 });
  });

  test("https では Secure を付ける", async () => {
    const { handler } = harness(() => ticketOk(), { secure: true });
    const cookies = setCookies(await handler(switchRequest()));
    expect(cookies[2]).toMatch(/; Secure; Max-Age=1800$|; Max-Age=1800; Secure$/);
  });

  test("戻り先の検査に通らない challenge では /login (戻り先なし)", async () => {
    const { handler } = harness(() => ticketOk());
    const response = await handler(switchRequest("a b&x=1"));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
    expect(setCookies(response)).toHaveLength(3);
  });

  test("発行が 200 でない・通信の失敗・本文が違う → Set-Cookie なしで 303 (今と同じ遷移)。logout は呼ばない", async () => {
    const failures: Array<() => Response | Promise<Response>> = [
      () => problem(403, "not_permitted"),
      () => problem(422, "switch_unavailable"),
      () => problem(410, "consent_expired"),
      () => problem(409, "consent_in_progress"),
      () => problem(500, "internal"),
      () => json(200, { type: "other", switch_ticket: "T" }),
      () => json(200, { type: "link_consent_switch_ticket" }),
      () => json(200, { type: "link_consent_switch_ticket", switch_ticket: "" }),
      () => new Response("not json", { status: 200 }),
      () => {
        throw new Error("connection refused");
      },
    ];
    for (const failure of failures) {
      const { logouts, handler } = harness(() => failure());
      const response = await handler(switchRequest());
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(SWITCH_PATH);
      expect(setCookies(response)).toEqual([]);
      expect(logouts).toHaveLength(0);
    }
  });

  test("logout が ok:false (Kratos の失効に成功しない) または例外 → Set-Cookie なしで 303。cookie は 1 つも変えない", async () => {
    for (const logout of [(): SwitchLogoutResult => ({ ok: false }), (): SwitchLogoutResult => {
      throw new Error("boom");
    }]) {
      const { calls, logouts, handler } = harness(() => ticketOk(), { logout });
      const response = await handler(switchRequest());
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(SWITCH_PATH);
      expect(setCookies(response)).toEqual([]);
      expect(logouts).toHaveLength(1);
      expect(calls).toHaveLength(1);
    }
  });

  test("SW-N5 switchAccount がない (mock・実モードでない) → 発行もログアウトもせず 303 (戻り先)。Set-Cookie なし", async () => {
    const { calls, logouts, handler } = harness(() => ticketOk(), { withSwitch: false });
    const response = await handler(switchRequest());
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(SWITCH_PATH);
    expect(setCookies(response)).toEqual([]);
    expect(calls).toHaveLength(0);
    expect(logouts).toHaveLength(0);
  });

  test("CSRF: Origin も Referer もない・別 origin は 403 で何も呼ばない。GET は 405。challenge がない・空は 400", async () => {
    const { calls, logouts, handler } = harness(() => ticketOk());
    expect((await handler(switchRequest(CHALLENGE, { cookie: "ory_kratos_session=S_A" }))).status).toBe(403);
    expect((await handler(switchRequest(CHALLENGE, { origin: "http://evil.test", cookie: "ory_kratos_session=S_A" }))).status).toBe(403);
    expect((await handler(new Request(`${APP}/oauth2/consent/switch`))).status).toBe(405);
    expect((await handler(switchRequest(null))).status).toBe(400);
    expect((await handler(switchRequest(""))).status).toBe(400);
    expect(calls).toHaveLength(0);
    expect(logouts).toHaveLength(0);
  });

  test("linkConsent でない既定のハンドラー (booskiff) にはこの経路がない", async () => {
    const handler = createConsentHandler({ emumetApiUrl: API, appOrigin: APP });
    const response = await handler(switchRequest());
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("同意の GET が 403 のときの引換 (B-S1〜B-S5 / E11 の BFF の扱い)", () => {
  const forbidden = (call: Call): Response => (call.url.startsWith(GET_URL) ? problem(403, "not_permitted") : json(500, {}));

  test("B-S1 引換が 200 で検査に通る → その URL に 302、ratcap_switch を消す。引換は ticket と challenge、B の session cookie だけ", async () => {
    const { calls, handler } = harness((call) => (call.url === REDEEM_URL ? json(200, { redirect_to: RESUME }) : forbidden(call)));
    const response = await handler(getRequest(CHALLENGE, await cookieOf()));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(RESUME);
    expect(setCookies(response)).toEqual(["ratcap_switch=; Path=/oauth2/consent; HttpOnly; SameSite=Lax; Max-Age=0"]);
    const redeem = calls.filter((call) => call.url === REDEEM_URL);
    expect(redeem).toHaveLength(1);
    expect(redeem[0]).toMatchObject({ method: "POST", body: { consent_challenge: CHALLENGE, switch_ticket: "TICKET_1" }, headers: { Cookie: "ory_kratos_session=S_B" } });
  });

  test("B-S2 / SW-N6 引換が 200 でも URL が検査に通らない → 失敗画面・警告ログ・ratcap_switch を消す。302 しない", async () => {
    const refused = [
      `http://evil.test/oauth2/auth?client_id=c1&prompt=login`,
      `${HYDRA}/x/oauth2/auth?client_id=c1&prompt=login`,
      `${HYDRA}/oauth2/auth?client_id=c1`,
      `${HYDRA}/oauth2/auth?client_id=c1&prompt=login+consent`,
      `${HYDRA}/oauth2/auth?client_id=c1&prompt=login&prompt=login`,
      `${HYDRA}/oauth2/auth?client_id=c1&prompt=none`,
      `${HYDRA}/oauth2/auth?client_id=c1&prompt=login#frag`,
      `http://user:pw@hydra.test/oauth2/auth?client_id=c1&prompt=login`,
      `https://hydra.test/oauth2/auth?client_id=c1&prompt=login`,
      "/oauth2/auth?client_id=c1&prompt=login",
    ];
    for (const target of [...refused, "", null, 42]) {
      warn.mockClear();
      const { handler } = harness((call) => (call.url === REDEEM_URL ? json(200, { redirect_to: target }) : forbidden(call)));
      const response = await handler(getRequest(CHALLENGE, await cookieOf()));
      expect(response.status, String(target)).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toContain(T.failTitle);
      expect(setCookies(response)).toEqual(["ratcap_switch=; Path=/oauth2/consent; HttpOnly; SameSite=Lax; Max-Age=0"]);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  });

  test("Hydra の公開 URL に path があっても、その path + /oauth2/auth と完全一致のときだけ通る", async () => {
    const config = (hydra: string): SwitchAccountConfig => ({
      logout: async () => ({ ok: false }),
      hydraPublicUrl: hydra,
      secure: false,
      seal: (value) => sealWithKey(KEY, value),
      unseal: (value) => unsealWithKey(KEY, value),
      now: () => NOW,
    });
    const run = async (hydra: string, target: string): Promise<number> => {
      const handler = createConsentHandler({
        emumetApiUrl: API,
        appOrigin: APP,
        linkConsent: true,
        autoReturnDelayMs: null,
        switchAccount: config(hydra),
        fetch: async (input) => (String(input) === REDEEM_URL ? json(200, { redirect_to: target }) : problem(403, "not_permitted")),
      });
      return (await handler(getRequest(CHALLENGE, await cookieOf()))).status;
    };
    expect(await run("http://hydra.test/prefix/", "http://hydra.test/prefix/oauth2/auth?a=1&prompt=login")).toBe(302);
    expect(await run("http://hydra.test/prefix/", "http://hydra.test/oauth2/auth?a=1&prompt=login")).toBe(200);
    expect(await run("http://hydra.test", "http://hydra.test/oauth2/auth?a=1&prompt=login")).toBe(302);
  });

  test("B-S3 409 switch_ticket_invalid・410・422 → 失敗画面、ratcap_switch を消す", async () => {
    for (const answer of [problem(409, "switch_ticket_invalid"), problem(410, "consent_expired"), problem(422, "switch_unavailable")]) {
      const { handler } = harness((call) => (call.url === REDEEM_URL ? answer.clone() : forbidden(call)));
      const response = await handler(getRequest(CHALLENGE, await cookieOf()));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(T.failTitle);
      expect(setCookies(response)).toEqual(["ratcap_switch=; Path=/oauth2/consent; HttpOnly; SameSite=Lax; Max-Age=0"]);
    }
  });

  test("B-S4 403・409 consent_in_progress・5xx・通信の失敗・応答なし → 失敗画面、ratcap_switch は残す (消費前なら再読み込みで再試行できる)", async () => {
    const answers: Array<() => Response | Promise<Response>> = [
      () => problem(403, "not_permitted"),
      () => problem(409, "consent_in_progress"),
      () => problem(500, "internal"),
      () => problem(503, "unavailable"),
      () => new Response("", { status: 502 }),
      () => {
        throw new Error("connection reset");
      },
      () => new Promise<Response>((_resolve, reject) => setTimeout(() => reject(new DOMException("timed out", "TimeoutError")), 1)),
    ];
    for (const answer of answers) {
      const { handler } = harness((call) => (call.url === REDEEM_URL ? answer() : forbidden(call)));
      const response = await handler(getRequest(CHALLENGE, await cookieOf()));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(T.failTitle);
      expect(setCookies(response)).toEqual([]);
      expect(response.headers.get("location")).toBeNull();
    }
  });

  test("B-S5 引換を頼まない: cookie なし・改変・kind 違い・期限切れ・ref 不一致・同名が複数・switchAccount なし。403 は今のまま失敗画面", async () => {
    const valid = await sealedSwitchCookie();
    const cases: Array<{ readonly name: string; readonly cookie: string | null; readonly withSwitch?: boolean; readonly warned: boolean }> = [
      { name: "cookie なし", cookie: null, warned: false },
      { name: "Kratos の cookie だけ", cookie: "ory_kratos_session=S_B", warned: false },
      { name: "改変", cookie: `ory_kratos_session=S_B; ratcap_switch=${valid.slice(0, -4)}AAAA`, warned: true },
      { name: "封印されていない値", cookie: "ory_kratos_session=S_B; ratcap_switch=abc", warned: true },
      { name: "kind 違い", cookie: await cookieOf({ kind: "session" }), warned: true },
      { name: "v 違い", cookie: await cookieOf({ v: 2 }), warned: true },
      { name: "ticket が空", cookie: await cookieOf({ ticket: "" }), warned: true },
      { name: "期限切れ", cookie: await cookieOf({ exp: NOW }), warned: true },
      { name: "ref 不一致 (別の challenge の券)", cookie: await cookieOf({}, "ch_other"), warned: false },
      { name: "同名が複数", cookie: `ory_kratos_session=S_B; ratcap_switch=${valid}; ratcap_switch=${valid}`, warned: false },
      { name: "switchAccount なし", cookie: await cookieOf(), withSwitch: false, warned: false },
    ];
    for (const item of cases) {
      warn.mockClear();
      const { calls, handler } = harness(forbidden, item.withSwitch === undefined ? {} : { withSwitch: item.withSwitch });
      const response = await handler(getRequest(CHALLENGE, item.cookie));
      expect(response.status, item.name).toBe(200);
      expect(await response.text(), item.name).toContain(T.failTitle);
      expect(calls.filter((call) => call.url === REDEEM_URL), item.name).toHaveLength(0);
      expect(setCookies(response), item.name).toEqual([]);
      expect(warn.mock.calls.length > 0, item.name).toBe(item.warned);
    }
  });

  test("403 以外の GET (200 の一覧・410・400) では、cookie があっても引換を頼まない", async () => {
    const answers = [json(200, (E1 as { get: { body: unknown } }).get.body), problem(410, "consent_expired"), problem(400, "invalid_request")];
    for (const answer of answers) {
      const { calls, handler } = harness((call) => (call.url.startsWith(GET_URL) ? answer.clone() : json(500, {})));
      const response = await handler(getRequest(CHALLENGE, await cookieOf()));
      expect(response.status).toBe(200);
      expect(calls.filter((call) => call.url === REDEEM_URL)).toHaveLength(0);
      expect(setCookies(response)).toEqual([]);
    }
  });
});

describe("切替の経路の最初の GET の障害 (B-S7 / K2)", () => {
  test("有効な券の cookie と一致する ref があるとき、GET の通信失敗・5xx・形の違う 200 は連携同意の失敗画面 (502 ではない)。cookie は残し、引換は 0 回", async () => {
    const answers: Array<() => Response | Promise<Response>> = [
      () => {
        throw new Error("connection refused");
      },
      () => problem(500, "internal"),
      () => problem(502, "bad_gateway"),
      () => new Response("", { status: 503 }),
      () => new Response("not json", { status: 200 }),
    ];
    for (const answer of answers) {
      const { calls, handler } = harness(() => answer());
      const response = await handler(getRequest(CHALLENGE, await cookieOf()));
      const html = await response.text();
      expect(html).toContain(T.failTitle);
      expect(html).not.toContain(UI.upstreamTitle);
      expect(setCookies(response)).toEqual([]);
      expect(response.headers.get("location")).toBeNull();
      expect(calls.filter((call) => call.url === REDEEM_URL)).toHaveLength(0);
    }
  });

  test("この経路に当たらない GET (cookie なし・無効・ref 不一致・switchAccount なし) の通信失敗・5xx は今のまま汎用の 502", async () => {
    const cases: Array<{ readonly cookie: string | null; readonly withSwitch?: boolean }> = [
      { cookie: null },
      { cookie: "ory_kratos_session=S_B; ratcap_switch=abc" },
      { cookie: await cookieOf({}, "ch_other") },
      { cookie: await cookieOf({ exp: NOW }) },
      { cookie: await cookieOf(), withSwitch: false },
    ];
    for (const item of cases) {
      for (const answer of [(): Response => problem(500, "internal"), (): Response => {
        throw new Error("connection refused");
      }]) {
        const { handler } = harness(() => answer(), item.withSwitch === undefined ? {} : { withSwitch: item.withSwitch });
        const response = await handler(getRequest(CHALLENGE, item.cookie));
        expect(response.status).toBe(502);
        expect(await response.text()).toContain(UI.upstreamTitle);
      }
    }
  });
});

describe("契約の例 E11 との照合", () => {
  type E11Doc = {
    readonly bff: { readonly cases: ReadonlyArray<{ readonly given: string; readonly expect: string }> };
    readonly derive: { readonly positive: ReadonlyArray<{ readonly id: string; readonly expect: string }> };
  };
  const doc = E11 as unknown as E11Doc;

  test("導出の正例 (Emumet が返す URL) は、BFF の検査にすべて通る (Hydra の公開 URL = https://hydra.example)", async () => {
    expect(doc.derive.positive).toHaveLength(5);
    for (const positive of doc.derive.positive) {
      const handler = createConsentHandler({
        emumetApiUrl: API,
        appOrigin: APP,
        linkConsent: true,
        autoReturnDelayMs: null,
        switchAccount: {
          logout: async () => ({ ok: false }),
          hydraPublicUrl: "https://hydra.example",
          secure: false,
          seal: (value) => sealWithKey(KEY, value),
          unseal: (value) => unsealWithKey(KEY, value),
          now: () => NOW,
        },
        fetch: async (input) => (String(input) === REDEEM_URL ? json(200, { redirect_to: positive.expect }) : problem(403, "not_permitted")),
      });
      const response = await handler(getRequest(CHALLENGE, await cookieOf()));
      expect(response.status, positive.id).toBe(302);
      expect(response.headers.get("location"), positive.id).toBe(positive.expect);
    }
  });

  // E11 の「BFF の扱い」の各項目 (given と expect の文言そのもの) と、それを確かめるこのファイルの試験 (名前の先頭) の対応。
  // 項目の文言・順序・件数が契約の写しと違えば、この表を見直すまで下の試験が落ちる。
  const COVERED_BY: ReadonlyArray<{ readonly given: string; readonly expect: string; readonly tests: readonly string[] }> = [
    { given: "発行が 200 でない、または通信の失敗", expect: "Set-Cookie なしで 303 (戻り先)", tests: ["発行が 200 でない・通信の失敗・本文が違う"] },
    { given: "Kratos の logout が成功しない", expect: "Set-Cookie なしで 303 (戻り先)", tests: ["logout が ok:false"] },
    {
      given: "発行が 200 で、Kratos の logout が成功",
      expect: "ログアウトの cookie の削除と ratcap_switch を付けて 303 (戻り先)",
      tests: ["成功: 発行が 200 で logout が成功"],
    },
    { given: "GET が 403、ref が一致、引換が 200 で URL の検査に通る", expect: "その URL に 302、ratcap_switch を消す", tests: ["B-S1 引換が 200 で検査に通る"] },
    {
      given: "引換が 200 だが検査で拒否 (origin 違い、path 違い、prompt なし・複数、fragment あり、userinfo あり)",
      expect: "失敗画面・警告ログ、ratcap_switch を消す、302 しない",
      tests: ["B-S2 / SW-N6 引換が 200 でも URL が検査に通らない"],
    },
    { given: "引換が 409 `switch_ticket_invalid` / 410 / 422", expect: "失敗画面、ratcap_switch を消す", tests: ["B-S3 409 switch_ticket_invalid"] },
    {
      given: "引換が 403 / 409 `consent_in_progress` / 5xx / 通信の失敗 / 応答なし",
      expect: "失敗画面、ratcap_switch を残す",
      tests: ["B-S4 403・409 consent_in_progress"],
    },
    {
      given: "切替の経路 (有効な券の cookie、ref が一致) の最初の GET が通信失敗または 5xx",
      expect: "既存の連携同意の失敗画面 (汎用の 502 ではない)、ratcap_switch を残す、引換は試さない、session の cookie は変えない",
      tests: ["有効な券の cookie と一致する ref があるとき"],
    },
    { given: "cookie なし・無効・ref 不一致の GET が通信失敗または 5xx", expect: "今のまま (汎用の 502)", tests: ["この経路に当たらない GET"] },
    { given: "GET が 403 で、cookie なし・ref 不一致", expect: "失敗画面、引換は試さない", tests: ["B-S5 引換を頼まない"] },
  ];

  test("BFF の扱いの項目は、契約の写し (E11) の文言のまま 1 件ずつ、このファイルの試験に対応している", async () => {
    expect(doc.bff.cases.map(({ given, expect: outcome }) => ({ given, expect: outcome }))).toEqual(COVERED_BY.map(({ given, expect: outcome }) => ({ given, expect: outcome })));
    const source = await Bun.file(import.meta.path).text();
    for (const item of COVERED_BY) {
      expect(item.tests.length, item.given).toBeGreaterThan(0);
      for (const name of item.tests) expect(source.includes(`test("${name}`), `${item.given}: 試験 "${name}…" がある`).toBe(true);
    }
  });
});
