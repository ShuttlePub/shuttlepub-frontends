// ============================================================
// 登録の送信元の上限 (計画 A-G7) に使う送信元。信頼する proxy (`AUTH_TRUSTED_PROXY_IPS`) の扱いは、
// Emumet の登録保護にあった規則 (server/src/route/registration_protection/public/source.rs) を移したもの。
// 値は Emumet に不透明な hash で渡す。
// ============================================================

import { createHash } from "node:crypto";
import { isIP } from "node:net";

const MAX_TRUSTED = 32;
const MAX_HEADER_BYTES = 1024;
const MAX_CHAIN = 16;

/** IPv6 を 8 つの 16 進の組にする (`::` と末尾の IPv4 表記を展開する)。 */
function ipv6Groups(address: string): number[] {
  const tail = address.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  let text = address;
  if (tail) {
    const [a, b, c, d] = tail[2]!.split(".").map(Number) as [number, number, number, number];
    text = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", rest] = text.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = rest === undefined || rest === "" ? [] : rest.split(":");
  const zeros = rest === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array<string>(zeros).fill("0"), ...right].map((group) => Number.parseInt(group, 16));
}

/** IP アドレスの正規の形 (IPv4 に写る IPv6 は IPv4)。アドレスでなければ null。 */
function normalize(value: string): string | null {
  const kind = isIP(value);
  if (kind === 4) return value;
  // zone id (`%eth0`) はアドレスではないので受け付けない
  if (kind !== 6 || value.includes("%")) return null;
  const groups = ipv6Groups(value);
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff].join(".");
  }
  return groups.map((group) => group.toString(16)).join(":");
}

/** 信頼する proxy の一覧。アドレスだけを受け付け、誤った設定は null (どの送信元も通さない)。 */
export function trustedProxies(raw: string | undefined): ReadonlySet<string> | null {
  if (raw === undefined || raw.trim() === "") return new Set();
  const entries = raw.split(",");
  if (entries.length > MAX_TRUSTED) return null;
  const addresses = entries.map((entry) => normalize(entry.trim()));
  return addresses.some((address) => address === null) ? null : new Set(addresses as string[]);
}

/**
 * 送信元。信頼する proxy からの要求は `X-Forwarded-For` の信頼する末尾を除いた値、ほかは接続元。
 * IPv6 は /64。決められない (信頼する proxy の header が誤り) ときは null。
 */
export function clientSource(peer: string | null, forwardedFor: string | null, trusted: ReadonlySet<string> | null): string | null {
  if (trusted === null) return null;
  const direct = peer === null ? null : normalize(peer);
  // 接続元が分からない要求は、相手が選べる値で分けずに 1 つにまとめる
  if (direct === null) return "unknown";
  let source = direct;
  if (trusted.has(direct)) {
    // 同じ名前の header が複数あると Headers は ", " でつなぐので、proxy が 1 本にまとめた値と区別せず末尾から読む
    if (forwardedFor === null || Buffer.byteLength(forwardedFor) > MAX_HEADER_BYTES) return null;
    const entries = forwardedFor.split(",");
    if (entries.length > MAX_CHAIN) return null;
    const chain = entries.map((entry) => normalize(entry.trim()));
    if (chain.some((address) => address === null)) return null;
    source = (chain as string[]).findLast((address) => !trusted.has(address)) ?? chain[0]!;
  }
  if (!source.includes(":")) return source;
  return `${source.split(":").slice(0, 4).join(":")}::/64`;
}

export function sourceHash(source: string): string {
  return createHash("sha256").update(`emumet-web/registration-source:${source}`).digest("hex");
}
