import { TRANSLATIONS, formatText, isConsentReturnTo, placeText, type LinkConsentText } from "@shuttlepub/auth-core";
import type { Language } from "@shuttlepub/auth-core";
import type {
  LinkClient,
  LinkGroup,
  LinkMode,
  LinkProfile,
  ShowLinkConsent,
} from "@shuttlepub/auth-core";

const esc = (value: string): string => Bun.escapeHTML(value);

const PATHS = {
  sign: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  userplus: '<circle cx="10" cy="8" r="4"/><path d="M2 21a8 8 0 0 1 13-6.2"/><path d="M19 15v6M16 18h6"/>',
  building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  back: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  ext: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  role: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  eyeoff: '<path d="M9.9 4.2A10 10 0 0 1 12 4c7 0 10 8 10 8a13 13 0 0 1-1.7 2.7M6.6 6.6A13 13 0 0 0 2 12s3 8 10 8a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  minus: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  moveh: '<path d="M4 8h14l-3-3M20 16H6l3 3"/>',
  swap: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  lockusers: '<circle cx="8" cy="7.5" r="3.5"/><path d="M1.5 20.5a6.5 6.5 0 0 1 11-4.7"/><rect x="13" y="14" width="9.5" height="7.5" rx="1.6" fill="currentColor" stroke="none"/><path d="M15.2 14v-1.6a2.55 2.55 0 0 1 5.1 0V14"/>',
} as const;

type IconName = keyof typeof PATHS;

function icon(name: IconName, cls = "", label?: string): string {
  const aria = label === undefined
    ? 'aria-hidden="true"'
    : `role="img" aria-label="${esc(label)}"`;
  const title = label === undefined ? "" : `<title>${esc(label)}</title>`;
  return `<svg class="i ${cls}" viewBox="0 0 24 24" ${aria}>${title}${PATHS[name]}</svg>`;
}

const OFFICIAL_SVG = '<svg class="seal" viewBox="0 0 24 24" aria-hidden="true"><path class="b" d="M12 1.8l2.6 1.9 3.2-.1 1 3.1 2.6 1.9-1 3.1 1 3.1-2.6 1.9-1 3.1-3.2-.1L12 22.2l-2.6-1.9-3.2.1-1-3.1-2.6-1.9 1-3.1-1-3.1 2.6-1.9 1-3.1 3.2.1z"/><path class="c" d="m8.2 12.2 2.6 2.6 5-5.2"/></svg>';

export const LINK_CONSENT_PATH = "/oauth2/consent";
export const LINK_CONSENT_POST_PATH = "/oauth2/consent/link";

export type ClientMeta = {
  readonly name: string;
  readonly origin: string;
  readonly official: boolean;
};

export type ProfileMeta = {
  readonly name: string;
  readonly username: string;
};

export type ViewContext = {
  readonly language: Language;
  readonly challenge: string;
  readonly homeUrl: string;
  readonly appOrigin: string;
  readonly autoReturnDelayMs: number | null;
  /** 今のアカウントの表示名 (Kratos whoami の identity traits。取れなければ null で、ナビと本文の行を出さない) */
  readonly account: string | null;
  /** acct の @host (Emumet の公開ホストの設定。無ければ null で @username だけを出す) */
  readonly instanceHost: string | null;
};

export type SelectionFields = {
  readonly submissionId: string;
  readonly profileId: string;
  readonly selectionToken: string;
  readonly includePrivate: boolean | null;
  readonly profile: ProfileMeta;
  readonly client: ClientMeta;
};

function text(language: Language): LinkConsentText {
  return TRANSLATIONS[language].linkConsent;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function clientMetaOf(client: LinkClient): ClientMeta {
  return { name: client.name, origin: client.origin, official: client.official };
}

/**
 * 同じタブで戻る同意の URL。challenge は emumet-web 側の検査 (consent URL の正規表現) が許す文字種のまま (`=` も生のまま) 使い、
 * 外側の return_to の値だけを URL エンコードする (内側もエンコードすると `=` が `%3D` になり、検査に通らない)。
 * 検査に通らない challenge では return_to を付けない (戻り先なしで作成・ログインへ進む)。
 */
function consentReturnTo(context: ViewContext): string | null {
  const consent = `${LINK_CONSENT_PATH}?consent_challenge=${context.challenge}`;
  return isConsentReturnTo(consent) ? consent : null;
}

function withReturnTo(context: ViewContext, path: string): string {
  const consent = consentReturnTo(context);
  const base = `${context.appOrigin.replace(/\/$/, "")}${path}`;
  return consent === null ? base : `${base}?return_to=${encodeURIComponent(consent)}`;
}

function createProfileUrl(context: ViewContext): string {
  return withReturnTo(context, "/accounts/new");
}

/** 「別のアカウントでログイン」は、押した時点でログアウトする POST (BFF の switch 経路)。同じ challenge に戻るリンクではない。 */
export const LINK_CONSENT_SWITCH_PATH = "/oauth2/consent/switch";
const SWITCH_FORM_ID = "lc-switch";

/** 切替の後の戻り先。challenge が戻り先の検査を通れば `/login?return_to=<同意 URL>`、通らなければ `/login` (戻り先なし)。 */
export function switchReturnPath(challenge: string): string {
  const consent = `${LINK_CONSENT_PATH}?consent_challenge=${challenge}`;
  return isConsentReturnTo(consent) ? `/login?return_to=${encodeURIComponent(consent)}` : "/login";
}

function acctOf(username: string, host: string | null): string {
  return host === null ? `@${username}` : `@${username}@${host}`;
}

const STYLE = `
:root{--emumet-info-fallback:#89b4fa;--sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace}
*{box-sizing:border-box}
html,body{margin:0}
body{font-family:var(--sans);background:var(--theme-bg-secondary);color:var(--theme-text-primary);-webkit-font-smoothing:antialiased;font-size:14px;line-height:1.45}
.app{background:var(--theme-bg-secondary);min-height:100vh}
button,input{font:inherit;color:inherit}
:focus-visible{outline:2px solid color-mix(in srgb,var(--theme-accent) 70%,transparent);outline-offset:2px}
[hidden]{display:none!important}
svg.i{width:16px;height:16px;flex-shrink:0;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;vertical-align:-3px}
svg.i.s{width:14px;height:14px;vertical-align:-2px}
svg.i.l{width:22px;height:22px}
.nav{background:var(--theme-bg-nav);border-bottom:1px solid var(--theme-border)}
.nav-in{max-width:56rem;margin:0 auto;padding:0 16px;height:48px;display:flex;align-items:center;justify-content:space-between}
.brand{font-size:16px;font-weight:700;letter-spacing:-.01em;color:var(--theme-text-heading)}
.nav-user{font-size:13px;color:var(--theme-text-muted);display:inline-flex;gap:4px;align-items:center;min-width:0}
.nav-user .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:48vw}
.content{max-width:30rem;margin:0 auto;padding:20px 16px 26px}
.surface{border-radius:var(--theme-radius-lg);border:1px solid var(--theme-border);background:var(--theme-bg-surface);box-shadow:var(--theme-shadow)}
.card{padding:14px}
.head{display:flex;align-items:center;gap:6px;margin-bottom:10px}
.head .spacer{flex:1}
h1.title{margin:0;font-size:16px;font-weight:600;color:var(--theme-text-heading)}
.dots{display:inline-flex;gap:4px}
.dots span{width:6px;height:6px;border-radius:99px;background:var(--theme-border)}
.dots span.on{background:var(--theme-accent);width:16px}
.dots span.skip{background:transparent;box-shadow:inset 0 0 0 1px var(--theme-text-muted);opacity:.7}
.muted{color:var(--theme-text-muted)}
.sec{color:var(--theme-text-secondary)}
.small{font-size:12px}
.mono{font-family:var(--mono)}
.row{display:flex;align-items:center;gap:8px;min-width:0}
.mt{margin-top:10px}
.svc-icon{width:40px;height:40px;flex-shrink:0;border-radius:var(--theme-radius);background:var(--theme-bg-primary);border:1px solid var(--theme-border);color:var(--theme-text-heading);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:17px}
.svc-icon.sm{width:28px;height:28px;font-size:13px;border-radius:8px}
.svc-name{font-weight:600;color:var(--theme-text-heading);display:inline-flex;align-items:center;gap:4px}
.origin{font-family:var(--mono);font-size:12px;color:var(--theme-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chips{display:flex;flex-wrap:wrap;gap:4px}
.chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border:1px solid var(--theme-border);border-radius:99px;font-size:12px;color:var(--theme-text-secondary);background:var(--theme-bg-primary);white-space:nowrap}
.chip.flat{background:transparent}
.chip.ok{color:var(--theme-success);border-color:color-mix(in srgb,var(--theme-success) 45%,transparent);background:transparent;padding:0 6px;font-weight:500;flex-shrink:0}
.chip.lnk{color:var(--theme-warning);border-color:color-mix(in srgb,var(--theme-warning) 40%,transparent);background:transparent;padding:0 6px;flex-shrink:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.btnrow{margin-top:12px;display:flex;justify-content:flex-end;gap:6px;align-items:center;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;font-size:14px;font-weight:500;border-radius:var(--theme-radius);cursor:pointer;border:1px solid transparent;background:transparent;text-decoration:none}
.btn.primary{background:var(--theme-accent);color:var(--theme-bg-secondary)}
.btn.primary:hover{background:var(--theme-accent-hover)}
.btn.primary:disabled{opacity:.45;cursor:not-allowed}
.btn.outline{color:var(--theme-text-primary);border-color:var(--theme-border)}
.btn.outline:hover{background:var(--theme-bg-primary)}
/* outline は emumet-web の /style.css (Tailwind) にも同名のユーティリティ (outline-style:solid) があり、枠が二重になる */
.btn.outline:not(:focus-visible){outline:0 none}
.btn.sm{padding:4px 9px;font-size:12px;gap:4px}
.grp-h{display:flex;align-items:center;gap:6px;margin:10px 0 4px;font-size:12px;font-weight:600;color:var(--theme-text-secondary)}
.grp-h:first-of-type{margin-top:0}
[data-frozen] [inert]>.grp-h:first-child{margin-top:10px}
.pf{display:flex;gap:10px;align-items:center;padding:6px 8px;border:1px solid var(--theme-border);border-radius:var(--theme-radius);background:var(--theme-bg-primary);cursor:pointer}
.pf+.pf{margin-top:4px}
.pf:hover{border-color:var(--theme-accent)}
.pf.sel{border-color:var(--theme-accent);box-shadow:inset 0 0 0 1px var(--theme-accent)}
.pf.dis{cursor:default;background:transparent;border-style:dashed}
.pf.dis:hover{border-color:var(--theme-border)}
.pf input[type=radio]{margin:0;accent-color:var(--theme-accent);width:15px;height:15px;flex-shrink:0}
.av{width:32px;height:32px;flex-shrink:0;display:flex;align-items:center;justify-content:center;border-radius:10px;background:var(--theme-accent);color:var(--theme-bg-secondary);font-weight:700;font-size:14px}
.av.org{background:var(--emumet-info,var(--emumet-info-fallback))}
.pf.dis .av{opacity:.4}
.pf-main{min-width:0;flex:1}
.pf-name{font-weight:600;display:flex;align-items:center;gap:4px;min-width:0}
.pf-name .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pf.dis .pf-name{color:var(--theme-text-muted)}
.handle{font-family:var(--mono);font-size:12px;color:var(--theme-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sub2{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;row-gap:2px}
.sub2 .handle{flex-basis:100%}
.why{display:inline-flex;align-items:center;gap:3px;font-size:12px;color:var(--theme-warning);min-width:0;max-width:100%;cursor:default}
.why span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.why.tap{cursor:pointer;background:none;border:0;padding:0;text-align:left}
.why.tap:hover>span:first-of-type{text-decoration:underline}
.whymore{margin-left:4px;padding:0 6px;border-radius:99px;background:color-mix(in srgb,var(--theme-warning) 12%,transparent)}
.note{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 8px;border:1px dashed var(--theme-border);border-radius:var(--theme-radius);font-size:12px;color:var(--theme-text-secondary);margin-top:6px}
.note.alert{border-style:solid;border-color:color-mix(in srgb,var(--theme-warning) 45%,transparent);color:var(--theme-warning);background:color-mix(in srgb,var(--theme-warning) 6%,transparent)}
.note.err{color:var(--theme-error);border-color:color-mix(in srgb,var(--theme-error) 45%,transparent);background:rgba(239,68,68,0.08)}
.note .grow{flex:1;min-width:8em}
.note.col{flex-direction:column;align-items:stretch;gap:4px}
.notehead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:none;border:0;padding:0;color:inherit;font-size:12px;cursor:pointer;text-align:left;width:100%}
.notehead[aria-expanded=true]>svg:last-child{transform:rotate(180deg)}
.notehead .grow{white-space:nowrap}
.hlist{margin:0;padding:4px 0 0;list-style:none;border-top:1px dashed var(--theme-border)}
.hlist li{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:3px 0;line-height:1.4}
.hlist li .n{color:var(--theme-text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.empty{text-align:center;padding:10px 4px 2px}
.empty .ic{width:40px;height:40px;margin:0 auto 6px;border-radius:99px;display:flex;align-items:center;justify-content:center;background:var(--theme-bg-primary);color:var(--theme-text-muted);border:1px solid var(--theme-border)}
.ret{display:flex;align-items:center;gap:4px;margin-top:4px;justify-content:center}
.pair{display:flex;flex-direction:column;align-items:stretch;gap:2px;padding:6px 8px;border:1px solid var(--theme-border);border-radius:var(--theme-radius);background:var(--theme-bg-primary)}
.pair .side{display:flex;align-items:center;gap:6px;min-width:0;flex:1}
.pair .arr{color:var(--theme-text-muted);align-self:flex-start;margin-left:8px;transform:rotate(90deg)}
.pair .handle,.pair .origin{white-space:normal;word-break:break-all}
.orgline{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--emumet-info,var(--emumet-info-fallback))}
.perm2{display:flex;gap:8px;padding:7px 8px;border:1px solid var(--theme-border);border-radius:var(--theme-radius);background:var(--theme-bg-primary)}
.perm2+.perm2{margin-top:4px}
.perm2 .pi{width:26px;height:26px;border-radius:8px;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--theme-accent) 14%,transparent);color:var(--theme-accent);flex-shrink:0}
.perm2 .pm{min-width:0;flex:1}
.perm2 .t{font-weight:600}
.perm2 .d{font-size:12px;color:var(--theme-text-secondary);line-height:1.4}
.req{color:var(--theme-error);font-weight:700;margin-left:2px}
.subopt{display:inline-flex;align-items:center;gap:6px;margin-top:5px;padding:3px 8px 3px 4px;border:1px solid var(--theme-border);border-radius:12px;font-size:12px;cursor:pointer;flex-wrap:wrap;max-width:100%;row-gap:2px}
.subopt>span,.subopt>label{white-space:nowrap}
.subopt>label{cursor:pointer}
.subopt .ic2{display:inline-flex;gap:2px}
.subopt .ic2 svg.i{width:16px;height:16px}
.sw{position:relative;display:inline-flex}
.sw input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer}
.sw .track{width:28px;height:16px;border-radius:99px;background:var(--theme-border);position:relative;transition:background .15s;pointer-events:none}
.sw .track::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:99px;background:var(--theme-text-primary);transition:left .15s}
.sw input:checked+.track{background:var(--theme-accent)}
.sw input:checked+.track::after{left:14px;background:var(--theme-bg-secondary)}
.sw input:focus-visible+.track{outline:2px solid color-mix(in srgb,var(--theme-accent) 70%,transparent);outline-offset:2px}
.tw{display:inline-flex;align-items:baseline;white-space:nowrap}
.tw label{white-space:pre;cursor:pointer}
.termwrap{position:relative;display:inline-flex}
.term{background:none;border:0;padding:0;font:inherit;color:inherit;cursor:pointer;border-radius:3px;text-decoration:underline dotted;text-decoration-color:var(--theme-text-muted);text-underline-offset:3px}
.term:hover,.term[aria-expanded=true]{color:var(--theme-accent);text-decoration-color:currentColor}
.tip{position:relative;display:block;width:max-content;max-width:100%;margin-top:8px;white-space:normal;padding:4px 8px;font-size:12px;line-height:1.4;color:var(--theme-text-primary);background:var(--theme-bg-secondary);border:1px solid var(--theme-border);border-radius:8px;box-shadow:var(--theme-shadow)}
.tip[hidden]{display:none}
.tip::before{content:"";position:absolute;top:-5px;left:var(--arrow-x,12px);width:8px;height:8px;background:inherit;border-left:1px solid var(--theme-border);border-top:1px solid var(--theme-border);transform:rotate(45deg)}
.more2{margin-top:3px}
.more2 summary{list-style:none;display:inline-flex;align-items:center;gap:2px;font-size:12px;color:var(--theme-text-muted);cursor:pointer}
.more2 summary::-webkit-details-marker{display:none}
.more2[open] summary svg{transform:rotate(180deg)}
.move{display:inline-flex;align-items:center;gap:4px;margin-top:5px;padding:2px 8px;border-radius:99px;font-size:12px;color:var(--theme-warning);border:1px solid color-mix(in srgb,var(--theme-warning) 40%,transparent)}
.foot{display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;font-size:12px;color:var(--theme-text-muted)}
.foot span{display:inline-flex;align-items:center;gap:4px}
.xbtn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;margin:-6px -2px -6px -8px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--theme-error);cursor:pointer;flex-shrink:0}
.xbtn svg.i{width:18px;height:18px;stroke-width:2.4}
.xbtn:hover{opacity:.8}
.sealbtn{display:inline-flex;align-items:center;gap:3px;margin-left:4px;padding:0;background:none;border:0;cursor:pointer;border-radius:99px}
.sealtxt{font-size:11px;font-weight:600;color:var(--emumet-info,var(--emumet-info-fallback))}
svg.seal{width:16px;height:16px;flex-shrink:0}
svg.seal .b{fill:var(--emumet-info,var(--emumet-info-fallback))}
svg.seal .c{fill:none;stroke:var(--theme-bg-secondary);stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}
.ibtn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--theme-accent);cursor:pointer;flex-shrink:0;text-decoration:none;padding:0}
.ibtn:hover{border-color:var(--theme-border);background:var(--theme-bg-primary)}
.result{text-align:center}
.ricon{width:44px;height:44px;border-radius:99px;display:flex;align-items:center;justify-content:center;margin:0 auto 8px}
.ricon.ok{background:color-mix(in srgb,var(--theme-success) 18%,transparent);color:var(--theme-success)}
.ricon.ng{background:color-mix(in srgb,var(--theme-error) 16%,transparent);color:var(--theme-error)}
.ricon.neutral{background:var(--theme-bg-primary);color:var(--theme-text-secondary);border:1px solid var(--theme-border)}
.ricon.warn{background:color-mix(in srgb,var(--theme-warning) 16%,transparent);color:var(--theme-warning)}
.result .title{margin-bottom:4px}
.result .btnrow{justify-content:center}
.result h1.title,.result .small{overflow-wrap:anywhere}
.result .btnrow.stack{flex-wrap:nowrap}
.result .btnrow .btn{max-width:100%;min-width:0}
.result .btnrow .btn.icon{flex-shrink:0}
.btn .bl{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spinner{display:inline-block;width:11px;height:11px;border:2px solid currentColor;border-right-color:transparent;border-radius:99px;animation:spin 1s linear infinite;vertical-align:-1px;margin-right:4px}
@keyframes spin{to{transform:rotate(360deg)}}
@media (max-width:520px){
.nav-in{padding:0 10px}
.content{padding:8px 8px 26px}
.card{padding:12px}
.btnrow .btn{flex:1}
.btnrow .btn.icon{flex:0 0 auto;width:44px}
.btnrow.stack{flex-direction:column-reverse;align-items:stretch}
.btnrow.stack .btn.icon{align-self:center}
.note.alert .grow{flex-basis:calc(100% - 24px)}
.notehead>svg:last-child{order:2}
.notehead .chipset{order:3;flex-basis:100%;padding-left:22px}
}
.chipset{display:inline-flex;gap:4px;flex-wrap:wrap}
`;

const SCRIPT = `
(function(){
  var form=document.getElementById('lc-form');
  function sections(){return document.querySelectorAll('[data-step]');}
  function checked(){return form?form.querySelector('input[name=profile_id]:checked'):null;}
  var openTerm=null;
  function tipOf(b){return document.getElementById(b.getAttribute('aria-controls'));}
  function place(b){
    var t=tipOf(b);
    if(!t||t.hidden)return;
    var br=b.getBoundingClientRect();
    var tr=t.getBoundingClientRect();
    var x=br.left+br.width/2-tr.left-5;
    t.style.setProperty('--arrow-x',Math.max(4,Math.min(x,tr.width-12))+'px');
  }
  function setTip(b,open){
    var t=tipOf(b);
    if(!t)return;
    b.setAttribute('aria-expanded',String(open));
    t.hidden=!open;
    if(open){b.setAttribute('aria-describedby',t.id);openTerm=b;place(b);}
    else{b.removeAttribute('aria-describedby');if(openTerm===b)openTerm=null;}
  }
  function closeTips(){document.querySelectorAll('[data-term][aria-expanded=true]').forEach(function(b){setTip(b,false);});}
  function show(id){
    closeTips();
    sections().forEach(function(s){s.hidden=s.getAttribute('data-step')!==id;});
    window.scrollTo(0,0);
  }
  function sync(){
    var r=checked();
    var skip=!!r&&r.getAttribute('data-mode')==='skip';
    document.querySelectorAll('.dots').forEach(function(d){
      var third=d.children[2];
      if(third){third.classList.toggle('skip',skip);}
      d.setAttribute('aria-label',skip?d.getAttribute('data-label-skip'):d.getAttribute('data-label'));
    });
    document.querySelectorAll('.pf').forEach(function(p){
      var i=p.querySelector('input[type=radio]');
      p.classList.toggle('sel',!!i&&i.checked);
    });
    var next=document.getElementById('lc-next');
    var cont=document.getElementById('lc-continue');
    var frozen=!!form&&form.hasAttribute('data-frozen');
    if(next){next.hidden=skip;next.disabled=frozen||!r;}
    if(cont){cont.hidden=!skip;cont.disabled=frozen;}
  }
  document.addEventListener('click',function(e){
    var term=e.target.closest?e.target.closest('[data-term]'):null;
    if(term){
      e.preventDefault();
      var willOpen=term.getAttribute('aria-expanded')!=='true';
      closeTips();
      setTip(term,willOpen);
      return;
    }
    if(openTerm&&!(e.target.closest&&e.target.closest('.tip')))closeTips();
    var t=e.target.closest?e.target.closest('[data-go]'):null;
    if(t){
      e.preventDefault();
      var to=t.getAttribute('data-go');
      if(to==='s3'){var r=checked();if(!r)return;to='s3-'+r.getAttribute('data-idx');}
      show(to);return;
    }
    var toggle=e.target.closest?e.target.closest('[data-toggle]'):null;
    if(toggle){
      var target=document.getElementById(toggle.getAttribute('data-toggle'));
      if(target){var open=target.hidden;target.hidden=!open;toggle.setAttribute('aria-expanded',String(open));}
    }
  });
  document.addEventListener('focusin',function(e){
    var b=e.target;
    if(b&&b.matches&&b.matches('[data-term]:focus-visible')&&b.getAttribute('aria-expanded')!=='true'){closeTips();setTip(b,true);}
  });
  document.addEventListener('keydown',function(e){if(e.key==='Escape'&&openTerm)closeTips();});
  window.addEventListener('resize',function(){if(openTerm)place(openTerm);});
  if(form){
    form.addEventListener('change',sync);
    sync();
  }
  var auto=document.querySelector('[data-auto-return]');
  if(auto){
    var delay=Number(auto.getAttribute('data-delay'));
    var url=auto.getAttribute('data-auto-return');
    if(url&&delay>=0&&isFinite(delay)){setTimeout(function(){window.location.assign(url);},delay);}
  }
})();
`;

type Page = {
  readonly language: Language;
  readonly title: string;
  readonly body: string;
  readonly script?: boolean;
  readonly account?: string | null;
};

export function pageResponse(page: Page, headers: Readonly<Record<string, string>>): Response {
  const t = text(page.language);
  const html = `<!doctype html>
<html lang="${page.language}" data-color="catppuccin-mocha" data-shape="rounded">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(page.title)}</title><link rel="stylesheet" href="/style.css"><script src="/theme.js"></script><style>${STYLE}</style></head>
<body><div class="app"><nav class="nav"><div class="nav-in"><span class="brand">${esc(t.appName)}</span>${page.account ? `<span class="nav-user">${icon("user", "s")}<span class="nm">${esc(page.account)}</span></span>` : ""}</div></nav><div class="content">${page.body}</div></div><noscript><p class="small muted" style="text-align:center">${esc(t.jsRequired)}</p></noscript><script>${SCRIPT}</script></body>
</html>`;
  return new Response(html, { status: 200, headers });
}

function dots(language: Language, current: 1 | 2 | 3, skip: boolean): string {
  const t = text(language);
  const label = (withSkip: boolean): string => esc(formatText(t.stepLabel, { n: current, name: t.stepNames[current - 1] ?? "" })
    + (withSkip ? t.stepSkipped : ""));
  const items = [1, 2, 3].map((i) => `<span class="${[i === current ? "on" : "", i === 3 && skip ? "skip" : ""].filter(Boolean).join(" ")}"></span>`).join("");
  return `<span class="dots" role="img" aria-label="${label(skip)}" data-label="${label(false)}" data-label-skip="${label(true)}">${items}</span>`;
}

function cancelButton(language: Language): string {
  const t = text(language);
  return `<button type="submit" name="decision" value="deny" formnovalidate class="xbtn" aria-label="${esc(t.cancel)}" title="${esc(t.cancel)}">${icon("x")}</button>`;
}

function header(language: Language, title: string, step: 1 | 2 | 3, skip: boolean): string {
  return `<div class="head">${cancelButton(language)}<h1 class="title">${esc(title)}</h1><span class="spacer"></span>${dots(language, step, skip)}</div>`;
}

function serviceIcon(client: ClientMeta, small: boolean): string {
  const initial = Array.from(client.name)[0] ?? "?";
  return `<div class="svc-icon ${small ? "sm" : ""}" aria-hidden="true">${esc(initial.toUpperCase())}</div>`;
}

function sealButton(language: Language, client: ClientMeta, id: string): string {
  if (!client.official) return "";
  const t = text(language);
  return `<button type="button" class="sealbtn" data-toggle="${id}" aria-expanded="false" aria-controls="${id}" aria-label="${esc(t.officialLabel)}" title="${esc(t.officialLabel)}">${OFFICIAL_SVG}<span class="sealtxt" id="${id}" hidden>${esc(t.officialShort)}</span></button>`;
}

function serviceBlock(language: Language, client: ClientMeta, small: boolean, sealId: string): string {
  return `<div class="row">${serviceIcon(client, small)}<div style="min-width:0"><div class="svc-name">${esc(client.name)}${sealButton(language, client, sealId)}</div><div class="origin">${esc(client.origin)}</div></div></div>`;
}

const PERM_ICONS = ["sign", "inbox", "layers"] as const satisfies readonly IconName[];

function permissionChips(language: Language): string {
  const t = text(language);
  const names = [t.permSignName, t.permReceiveName, t.permCollectionName];
  return `<div class="chips">${names.map((name, index) => `<span class="chip">${icon(PERM_ICONS[index] ?? "sign", "s")}${esc(name)}</span>`).join("")}</div>`;
}

function acct(profile: LinkProfile, host: string | null): string {
  return acctOf(profile.username, host);
}

function avatar(profile: LinkProfile, organization: boolean): string {
  const initial = Array.from(profile.display_name)[0] ?? "?";
  return `<div class="av ${organization ? "org" : ""}" aria-hidden="true">${esc(initial.toUpperCase())}</div>`;
}

function roleLabel(language: Language, role: "owner" | "admin" | "member"): string {
  const t = text(language);
  return role === "owner" ? t.roleOwner : role === "admin" ? t.roleAdmin : t.roleMember;
}

type Row = { readonly profile: LinkProfile; readonly group: LinkGroup; readonly index: number };

export function profileRows(groups: readonly LinkGroup[]): Row[] {
  const rows: Row[] = [];
  for (const group of groups) {
    for (const profile of group.profiles) rows.push({ profile, group, index: rows.length });
  }
  return rows;
}

/** 先頭の選べる Profile を初期選択にする。collection_moved の後は未選択 (preselect=false)。 */
export function initialSelection(rows: readonly Row[], preselect: boolean): Row | null {
  if (!preselect) return null;
  return rows.find((row) => row.profile.selectable) ?? null;
}

function rowBadge(language: Language, client: ClientMeta, profile: LinkProfile): string {
  const t = text(language);
  const parts: string[] = [];
  if (profile.same_client_link_id !== null) {
    parts.push(`<span class="chip ok" title="${esc(formatText(t.linkedSameTitle, { service: client.name }))}">${icon("check", "s")}${esc(t.linkedSame)}</span>`);
  }
  if (profile.collection?.holder === "other" && profile.collection.host !== undefined) {
    const host = hostOf(profile.collection.host);
    parts.push(`<span class="chip lnk" title="${esc(formatText(t.linkedOtherTitle, { host }))}">${icon("link", "s")}${esc(host)}</span>`);
  }
  return parts.join("");
}

function whyBlock(language: Language, profile: LinkProfile, index: number): string {
  const t = text(language);
  if (profile.reason === "org_role") {
    const id = `why-${index}`;
    return `<button type="button" class="why tap" data-toggle="${id}" aria-expanded="false" aria-controls="${id}">${icon("lock", "s")}<span>${esc(t.noPermission)}</span><span class="whymore" id="${id}" hidden>${esc(t.ownerAdminOnly)}</span></button>`;
  }
  return `<span class="why">${icon("ban", "s")}<span>${esc(t.profileUnavailable)}</span></span>`;
}

function profileRow(language: Language, client: ClientMeta, row: Row, selected: boolean, host: string | null): string {
  const { profile, group, index } = row;
  const organization = group.kind === "organization";
  if (!profile.selectable) {
    return `<div class="pf dis">
    <input type="radio" disabled aria-label="${esc(profile.display_name)}">
    ${avatar(profile, organization)}
    <div class="pf-main"><div class="pf-name"><span class="n">${esc(profile.display_name)}</span></div>${whyBlock(language, profile, index)}</div></div>`;
  }
  return `<label class="pf ${selected ? "sel" : ""}">
    <input type="radio" name="profile_id" value="${esc(profile.profile_id)}" data-idx="${index}" data-mode="${esc(profile.mode ?? "new")}" ${selected ? "checked" : ""}>
    ${avatar(profile, organization)}
    <div class="pf-main"><div class="pf-name"><span class="n">${esc(profile.display_name)}</span></div>
    <div class="sub2"><span class="handle">${esc(acct(profile, host))}</span>${rowBadge(language, client, profile)}</div></div></label>`;
}

function groupHead(language: Language, group: LinkGroup): string {
  const t = text(language);
  if (group.kind === "organization") {
    return `${icon("building", "s", t.organization)}<span>${esc(group.org_name)}</span><span class="chip flat" title="${esc(t.roleTitle)}">${icon("role", "s")}${esc(roleLabel(language, group.role))}</span>`;
  }
  return `${icon("user", "s", t.personal)}<span>${esc(t.personal)}</span>`;
}

function groupedList(language: Language, client: ClientMeta, groups: readonly LinkGroup[], rows: readonly Row[], selected: Row | null, onlySelectable: boolean, host: string | null): string {
  let cursor = 0;
  return groups.map((group) => {
    const own = rows.slice(cursor, cursor + group.profiles.length);
    cursor += group.profiles.length;
    const shown = own.filter((row) => !onlySelectable || row.profile.selectable);
    if (shown.length === 0) return "";
    const label = group.kind === "organization" ? group.org_name : text(language).personal;
    return `<div class="grp-h">${groupHead(language, group)}</div><div role="radiogroup" aria-label="${esc(label)}">${shown.map((row) => profileRow(language, client, row, selected !== null && selected.index === row.index, host)).join("")}</div>`;
  }).join("");
}

function hiddenNote(language: Language, rows: readonly Row[], hasSelectable: boolean): string {
  const hidden = rows.filter((row) => !row.profile.selectable);
  if (hidden.length === 0) return "";
  const t = text(language);
  const byRole = hidden.filter((row) => row.profile.reason === "org_role").length;
  const unavailable = hidden.length - byRole;
  const list = hidden.map((row) => `<li><span class="n">${esc(row.profile.display_name)} <span class="muted">· ${esc(row.group.kind === "organization" ? row.group.org_name : t.personal)}</span></span><span class="why">${row.profile.reason === "org_role" ? `${icon("lock", "s")}${esc(t.ownerAdminOnly)}` : `${icon("ban", "s")}${esc(t.profileUnavailable)}`}</span></li>`).join("");
  const label = formatText(hasSelectable ? t.hiddenSome : t.hiddenAll, { n: hidden.length });
  const chips = `${byRole === 0 ? "" : `<span class="chip flat">${icon("lock", "s", t.noPermission)}${byRole}</span>`}${unavailable === 0 ? "" : `<span class="chip flat">${icon("ban", "s", t.profileUnavailable)}${unavailable}</span>`}`;
  return `<div class="note col"><button type="button" class="notehead" data-toggle="hidden-list" aria-expanded="false" aria-controls="hidden-list">${icon("eyeoff", "s")}<span class="grow">${esc(label)}</span><span class="chipset">${chips}</span>${icon("chev", "s")}</button><ul class="hlist" id="hidden-list" hidden>${list}</ul></div>`;
}

const FOLDING_THRESHOLD = 5;

export type ChooseOptions = {
  readonly submissionId: string;
  readonly preselect: boolean;
  readonly start?: "s1" | "s2";
  readonly banner: { readonly kind: "collection_moved"; readonly profileName: string } | null;
  /**
   * 障害 (確定前の 5xx・処理中) の後: 一覧はそのまま (操作不可)、帯に「再試行」を同居させ、保持している同じ提出 ID・同じ本文で再送する。
   * 主ボタンは無効。選び直しは新しい提出になるので、この状態では許さない。
   */
  readonly retry?: SelectionFields;
};

const RETRY_FORM_ID = "lc-retry";

function bannerHtml(language: Language, banner: ChooseOptions["banner"], retry: SelectionFields | undefined): string {
  const t = text(language);
  if (retry !== undefined) {
    return `<div class="note alert err" role="alert" style="margin:0 0 8px">${icon("alert", "s")}<span class="grow">${esc(t.outageBanner)}</span><button type="submit" form="${RETRY_FORM_ID}" class="btn outline sm" name="decision" value="allow">${icon("refresh", "s")}${esc(t.retry)}</button></div>`;
  }
  if (banner === null) return "";
  return `<div class="note alert err" role="alert" style="margin:0 0 8px">${icon("alert", "s")}<span class="grow">${esc(formatText(t.movedBanner, { name: banner.profileName }))}</span></div>`;
}

function chooseSection(context: ViewContext, data: ShowLinkConsent, rows: readonly Row[], selected: Row | null, options: ChooseOptions): string {
  const t = text(context.language);
  const client = clientMetaOf(data.client);
  const selectable = rows.filter((row) => row.profile.selectable);
  const fold = rows.length > FOLDING_THRESHOLD;
  const create = `<a class="btn outline sm" href="${esc(createProfileUrl(context))}">${icon("plus", "s")}${esc(t.createProfile)}</a>`;
  const skip = selected !== null && selected.profile.mode === "skip";
  let body: string;
  if (rows.length === 0) {
    body = `<div class="empty"><div class="ic">${icon("userplus", "l")}</div><div>${esc(t.noProfiles)}</div><div class="btnrow" style="justify-content:center;margin-top:8px">${create}</div><div class="small muted ret">${icon("undo", "s")}${esc(t.returnHint)}</div></div>`;
  } else if (selectable.length === 0) {
    const lead = `<div class="note alert">${icon("alert", "s")}<span class="grow">${esc(t.noSelectable)}</span>${create}</div><div class="small muted ret">${icon("undo", "s")}${esc(t.returnHint)}</div>`;
    body = fold ? lead + hiddenNote(context.language, rows, false) : `${lead}<div style="margin-top:8px">${groupedList(context.language, client, data.groups, rows, selected, false, context.instanceHost)}</div>`;
  } else {
    body = fold
      ? groupedList(context.language, client, data.groups, rows, selected, true, context.instanceHost) + hiddenNote(context.language, rows, true)
      : groupedList(context.language, client, data.groups, rows, selected, false, context.instanceHost);
  }
  const frozen = options.retry !== undefined;
  if (frozen) body = `<div inert>${body}</div>`;
  const hasPicker = selectable.length > 0;
  const buttons = hasPicker
    ? `<button type="button" class="btn outline icon" data-go="s1" aria-label="${esc(t.back)}" title="${esc(t.back)}">${icon("back", "s")}</button>
      <button type="button" class="btn primary" id="lc-next" data-go="s3" ${selected === null || frozen ? "disabled" : ""} ${skip ? "hidden" : ""}>${esc(t.next)} ${icon("arrow", "s")}</button>
      <button type="submit" class="btn primary" id="lc-continue" name="decision" value="allow" ${frozen ? "disabled" : ""} ${skip ? "" : "hidden"}>${icon("check", "s")}${esc(t.continueWithProfile)}</button>`
    : `<button type="button" class="btn outline icon" data-go="s1" aria-label="${esc(t.back)}" title="${esc(t.back)}">${icon("back", "s")}</button>
      <button type="button" class="btn primary" id="lc-next" data-go="s3" disabled>${esc(t.next)} ${icon("arrow", "s")}</button>`;
  return `<section data-step="s2" ${options.start === "s2" ? "" : "hidden"}><div class="surface card">${header(context.language, t.chooseTitle, 2, skip)}${bannerHtml(context.language, options.banner, options.retry)}${body}<div class="btnrow">${buttons}</div></div></section>`;
}

function connectSection(context: ViewContext, data: ShowLinkConsent, skip: boolean, start: "s1" | "s2"): string {
  const t = text(context.language);
  const client = clientMetaOf(data.client);
  return `<section data-step="s1" ${start === "s2" ? "hidden" : ""}><div class="surface card">${header(context.language, t.connectTitle, 1, skip)}
    ${serviceBlock(context.language, client, false, "seal-1")}
    <div class="mt small sec">${esc(t.requestIntro)}</div>
    <div style="margin-top:4px">${permissionChips(context.language)}</div>
    <div class="row mt small sec">${context.account === null ? "" : `${icon("user", "s")}<span>${esc(context.account)}</span>`}<button type="submit" form="${SWITCH_FORM_ID}" class="ibtn" aria-label="${esc(t.switchAccount)}" title="${esc(t.switchAccount)}">${icon("swap", "s")}</button></div>
    <div class="btnrow"><button type="button" class="btn primary" data-go="s2">${esc(t.chooseProfile)} ${icon("arrow", "s")}</button></div>
  </div></section>`;
}

/**
 * 受け取りの行の非公開トグル。行全体を label で包まない (label の中に button があると、語を押したときスイッチまで切り替わる)。
 * 語 (includePrivateTerm) は button で、押す・キーボードでフォーカスすると、行のすぐ下の説明 (includePrivateHelp) が開く。
 * `idx` は確認画面の行の番号 (複数の確認画面で id が重ならない)。
 */
function privateSwitch(language: Language, profile: LinkProfile, idx: number): string {
  const t = text(language);
  const checked = profile.private_initial === true;
  const swId = `pv-sw-${idx}`;
  const tipId = `pv-tip-${idx}`;
  const aria = `${formatText(t.includePrivate, { term: t.includePrivateTerm })} (${t.includePrivateOptional})`;
  const [before = "", after = ""] = t.includePrivate.split("{term}");
  const part = (value: string): string => (value === "" ? "" : `<label for="${swId}">${esc(value)}</label>`);
  return `<div class="subopt"><span class="sw"><input type="checkbox" id="${swId}" name="ip:${esc(profile.profile_id)}" value="1" ${checked ? "checked" : ""} aria-label="${esc(aria)}"><span class="track"></span></span><span class="ic2"><span title="DM" style="display:inline-flex">${icon("mail", "", "DM")}</span>${icon("lockusers", "", t.followersOnly)}</span><span class="tw">${part(before)}<span class="termwrap"><button type="button" class="term" data-term aria-expanded="false" aria-controls="${tipId}">${esc(t.includePrivateTerm)}</button></span>${part(after)}</span><span class="muted small">${esc(t.includePrivateOptional)}</span></div><div class="tip" id="${tipId}" role="tooltip" hidden>${esc(t.includePrivateHelp)}</div>`;
}

function confirmSection(context: ViewContext, data: ShowLinkConsent, row: Row): string {
  const t = text(context.language);
  const { profile, group } = row;
  const client = clientMetaOf(data.client);
  const required = `<span class="req" aria-label="${esc(t.requiredMark)}" title="${esc(t.requiredMark)}">*</span>`;
  const moveHost = profile.collection?.holder === "other" && profile.collection.host !== undefined ? hostOf(profile.collection.host) : null;
  const permission = (iconName: IconName, name: string, desc: string, extra: string): string =>
    `<div class="perm2"><span class="pi">${icon(iconName)}</span><div class="pm"><div class="t">${esc(name)}${required}</div><div class="d">${esc(desc)}</div>${extra}</div></div>`;
  const receiveExtra = data.requested.private
    ? privateSwitch(context.language, profile, row.index)
    : "";
  const collectionExtra = `${moveHost === null ? "" : `<div class="move">${icon("moveh", "s")}<span>${esc(formatText(t.moveFrom, { host: moveHost }))}</span></div>`}<details class="more2"><summary>${icon("chev", "s")}${esc(t.details)}</summary><div class="d">${esc(t.permCollectionMore)}</div></details>`;
  const service = client.name;
  return `<section data-step="s3-${row.index}" hidden><div class="surface card">${header(context.language, t.confirmTitle, 3, false)}
    <div class="pair">
      <div class="side">${avatar(profile, group.kind === "organization")}<div style="min-width:0"><div class="pf-name"><span class="n">${esc(profile.display_name)}</span></div><div class="handle">${esc(acct(profile, context.instanceHost))}</div>${group.kind === "organization" ? `<div class="orgline">${icon("building", "s", t.organization)}${esc(group.org_name)}</div>` : ""}</div></div>
      <span class="arr">${icon("arrow", "", t.pairTo)}</span>
      <div class="side">${serviceBlock(context.language, client, true, `seal-3-${row.index}`)}</div>
    </div>
    <div style="margin-top:8px">${permission("sign", t.permSignName, formatText(t.permSignDesc, { service }), "")}${permission("inbox", t.permReceiveName, formatText(t.permReceiveDesc, { service }), receiveExtra)}${permission("layers", t.permCollectionName, formatText(t.permCollectionDesc, { service }), collectionExtra)}</div>
    <div class="foot"><span>${icon("info", "s")}${esc(t.footUnlink)}</span></div>
    <div class="btnrow"><button type="button" class="btn outline icon" data-go="s2" aria-label="${esc(t.back)}" title="${esc(t.back)}">${icon("back", "s")}</button><button type="submit" class="btn primary" name="decision" value="allow">${icon("check", "s")}${esc(t.allow)}</button></div>
  </div></section>`;
}

function hiddenInput(name: string, value: string): string {
  return `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;
}

function selectionHiddenFields(profile: LinkProfile): string {
  const pid = profile.profile_id;
  return [
    hiddenInput(`selection_token:${pid}`, profile.selection_token ?? ""),
    hiddenInput(`ipf:${pid}`, profile.mode === "skip" ? "0" : "1"),
    hiddenInput(`name:${pid}`, profile.display_name),
    hiddenInput(`user:${pid}`, profile.username),
  ].join("");
}

function clientHiddenFields(client: ClientMeta): string {
  return [
    hiddenInput("client_name", client.name),
    hiddenInput("client_origin", client.origin),
    hiddenInput("client_official", client.official ? "1" : "0"),
  ].join("");
}

/** 障害後の再描画のため、表示用の一覧 (Emumet の GET の応答) をフォームに持たせる。再試行の送信は選択の項目だけを使う。 */
function listDataField(data: ShowLinkConsent): string {
  return hiddenInput(LIST_DATA_FIELD, JSON.stringify(data));
}

export const LIST_DATA_FIELD = "list_data";

function retryHiddenFields(context: ViewContext, fields: SelectionFields): string {
  const pid = fields.profileId;
  return hiddenInput("consent_challenge", context.challenge) + hiddenInput("submission_id", fields.submissionId) + hiddenInput("profile_id", pid)
    + hiddenInput(`selection_token:${pid}`, fields.selectionToken)
    + (fields.includePrivate === null ? "" : hiddenInput(`ipf:${pid}`, "1"))
    + (fields.includePrivate === true ? hiddenInput(`ip:${pid}`, "1") : "")
    + hiddenInput(`name:${pid}`, fields.profile.name) + hiddenInput(`user:${pid}`, fields.profile.username)
    + clientHiddenFields(fields.client);
}

export function renderChoose(context: ViewContext, data: ShowLinkConsent, options: ChooseOptions): Response {
  const rows = profileRows(data.groups);
  const held = options.retry;
  const selected = held === undefined
    ? initialSelection(rows, options.preselect)
    : rows.find((row) => row.profile.selectable && row.profile.profile_id === held.profileId) ?? null;
  const skip = selected !== null && selected.profile.mode === "skip";
  const confirmSections = rows
    .filter((row) => row.profile.selectable && row.profile.mode !== "skip")
    .map((row) => confirmSection(context, data, row))
    .join("");
  const client = clientMetaOf(data.client);
  const hidden = rows.filter((row) => row.profile.selectable).map((row) => selectionHiddenFields(row.profile)).join("")
    + clientHiddenFields(client);
  const body = `<form id="lc-form" method="post" action="${LINK_CONSENT_POST_PATH}" ${held === undefined ? "" : "data-frozen"}>${hiddenInput("consent_challenge", context.challenge)}${hiddenInput("submission_id", options.submissionId)}${listDataField(data)}${hidden}
${connectSection(context, data, skip, options.start ?? "s1")}${chooseSection(context, data, rows, selected, options)}${confirmSections}</form>${held === undefined ? "" : `<form id="${RETRY_FORM_ID}" method="post" action="${LINK_CONSENT_POST_PATH}">${retryHiddenFields(context, held)}${listDataField(data)}</form>`}<form id="${SWITCH_FORM_ID}" method="post" action="${LINK_CONSENT_SWITCH_PATH}">${hiddenInput("consent_challenge", context.challenge)}</form>`;
  return pageResponse({ language: context.language, title: text(context.language).connectTitle, body, account: context.account }, RESPONSE_HEADERS);
}

/** same-origin: no-referrer だとブラウザは同一 origin の POST にも `Origin: null` を付け、CSRF の Origin 照合 (consent.ts passesCsrf) で 403 になる (実ブラウザの visual 撮影で確認)。 */
export const RESPONSE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "same-origin",
} as const;

export type ResultKind =
  | { readonly kind: "success"; readonly redirectTo: string; readonly mode: LinkMode; readonly profile: ProfileMeta | null; readonly client: ClientMeta | null }
  | { readonly kind: "deny"; readonly redirectTo: string; readonly client: ClientMeta | null }
  | { readonly kind: "expired"; readonly returnOrigin: string | null; readonly client: ClientMeta | null }
  | { readonly kind: "restart"; readonly returnOrigin: string | null; readonly client: ClientMeta | null }
  | { readonly kind: "failed"; readonly client: ClientMeta | null };

function returningLine(language: Language, client: ClientMeta | null, redirectTo: string, context: ViewContext): string {
  const t = text(language);
  const label = client === null ? t.returning : formatText(t.returningTo, { service: client.name });
  const delay = context.autoReturnDelayMs;
  const auto = delay === null ? "" : ` data-auto-return="${esc(redirectTo)}" data-delay="${delay}"`;
  return `<div class="small muted" style="margin-top:6px"${auto}><span class="spinner" aria-hidden="true"></span>${esc(label)}</div>`;
}

/** 名前は表示だけに使う (href は呼び出し元が応答の値だけで決める)。長い名前は `.bl` で文字だけ省略し、全文は DOM (読み上げ名) に残す。 */
function backLink(language: Language, href: string, client: ClientMeta | null): string {
  const label = formatText(text(language).backToClient, { place: placeText(language, client?.name) });
  return `<a class="btn primary" href="${esc(href)}">${icon("ext", "s")}<span class="bl">${esc(label)}</span></a>`;
}

function homePrimary(language: Language, homeUrl: string): string {
  const t = text(language);
  return `<a class="btn primary" href="${esc(homeUrl)}" aria-label="${esc(t.home)}">${icon("home", "s")}${esc(t.homeShort)}</a>`;
}

/** 戻り先を言う行 (やり直しの案内など)。`{place}` は placeText だけで作る。 */
function placeLine(template: string, language: Language, client: ClientMeta | null): string {
  return formatText(template, { place: placeText(language, client?.name) });
}

function homeButton(language: Language, homeUrl: string): string {
  const label = text(language).home;
  return `<a class="btn outline icon" href="${esc(homeUrl)}" aria-label="${esc(label)}" title="${esc(label)}">${icon("home", "s")}</a>`;
}

/** 戻り先 (return_origin) があれば「ホームのアイコン + 戻る」、なければ主ボタンの「ホームへ」だけ。 */
function homeAndBack(context: ViewContext, returnOrigin: string | null, client: ClientMeta | null): string {
  return returnOrigin === null
    ? homePrimary(context.language, context.homeUrl)
    : `${homeButton(context.language, context.homeUrl)}${backLink(context.language, returnOrigin, client)}`;
}

export function renderResult(context: ViewContext, result: ResultKind): Response {
  const t = text(context.language);
  let inner: string;
  switch (result.kind) {
    case "success": {
      const skip = result.mode === "skip";
      const who = result.profile !== null && result.client !== null ? `${acctOf(result.profile.username, context.instanceHost)} → ${result.client.name}` : "";
      inner = `<div class="ricon ok">${icon("check", "l")}</div><h1 class="title">${esc(skip ? t.okSkipTitle : t.okTitle)}</h1>${who === "" ? "" : `<div class="small sec mono">${esc(who)}</div>`}${returningLine(context.language, result.client, result.redirectTo, context)}<div class="btnrow stack">${backLink(context.language, result.redirectTo, result.client)}</div>`;
      break;
    }
    case "deny":
      inner = `<div class="ricon neutral">${icon("minus", "l")}</div><h1 class="title">${esc(t.denyTitle)}</h1>${returningLine(context.language, result.client, result.redirectTo, context)}<div class="btnrow stack">${backLink(context.language, result.redirectTo, result.client)}</div>`;
      break;
    case "expired":
      inner = `<div class="ricon warn">${icon("clock", "l")}</div><h1 class="title">${esc(t.expiredTitle)}</h1><div class="small sec">${esc(placeLine(t.expiredBody, context.language, result.client))}</div><div class="btnrow stack">${homeAndBack(context, result.returnOrigin, result.client)}</div>`;
      break;
    case "restart":
      inner = `<div class="ricon warn">${icon("undo", "l")}</div><h1 class="title">${esc(placeLine(t.restartTitle, context.language, result.client))}</h1><div class="small sec">${esc(t.restartBody)}</div><div class="btnrow stack">${homeAndBack(context, result.returnOrigin, result.client)}</div>`;
      break;
    case "failed":
      inner = `<div class="ricon ng">${icon("alert", "l")}</div><h1 class="title">${esc(t.failTitle)}</h1><div class="small sec">${esc(placeLine(t.failBody, context.language, result.client))}</div><div class="btnrow stack">${homePrimary(context.language, context.homeUrl)}</div>`;
      break;
  }
  return pageResponse({ language: context.language, title: t.connectTitle, body: `<div class="surface card result">${inner}</div>`, account: context.account }, RESPONSE_HEADERS);
}

/** 確定前の 5xx・処理中で、表示用の一覧を持たないときの縮退表示: 同じ提出 ID と本文のまま「再試行」だけを出す (通常は renderChoose の retry を使う)。 */
export function renderRetry(context: ViewContext, fields: SelectionFields): Response {
  const t = text(context.language);
  const form = `<form method="post" action="${LINK_CONSENT_POST_PATH}">${retryHiddenFields(context, fields)}`
    + `<div class="btnrow stack"><button type="submit" class="btn primary" name="decision" value="allow">${icon("refresh", "s")}${esc(t.retry)}</button></div></form>`;
  const inner = `<div class="ricon warn">${icon("alert", "l")}</div><h1 class="title">${esc(t.outageBanner)}</h1>${form}`;
  return pageResponse({ language: context.language, title: t.connectTitle, body: `<div class="surface card result">${inner}</div>`, account: context.account }, RESPONSE_HEADERS);
}

/** 確定済み (GET の link_consent_committed / 409 consent_committed): resume_token での再試行だけが有効。 */
export function renderCommitted(context: ViewContext, committed: { readonly profileName: string; readonly resumeToken: string }, client: ClientMeta | null): Response {
  const t = text(context.language);
  const form = `<form method="post" action="${LINK_CONSENT_POST_PATH}">${hiddenInput("consent_challenge", context.challenge)}${hiddenInput("resume_token", committed.resumeToken)}${hiddenInput("resume_profile_name", committed.profileName)}${client === null ? "" : clientHiddenFields(client)}`
    + `<div class="btnrow stack"><button type="submit" class="btn primary" name="decision" value="allow">${icon("refresh", "s")}${esc(t.retry)}</button></div></form>`;
  const inner = `<div class="ricon warn">${icon("alert", "l")}</div><h1 class="title">${esc(t.committedTitle)}</h1><div class="small sec">${esc(formatText(t.committedBody, { name: committed.profileName }))}</div>${form}`;
  return pageResponse({ language: context.language, title: t.connectTitle, body: `<div class="surface card result">${inner}</div>`, account: context.account }, RESPONSE_HEADERS);
}

export { esc as escapeHtml };
export type { Row };
