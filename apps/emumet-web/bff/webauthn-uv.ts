// ============================================================
// passkey の UP と UV の検査 (D133)。Kratos v1.3.1 は userVerification を `preferred` までしか指定できないので、
// ブラウザの応答の authenticatorData の flags を BFF で確かめる。応答の本文は変えずに Kratos へ渡す。
// ============================================================

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
/** authenticatorData の flags の位置 (rpIdHash の 32 バイトの後)。 */
const FLAGS_OFFSET = 32;

export type PasskeyResponse = {
  /** WebAuthn の credential id (base64url)。 */
  readonly rawId: string;
  /** UP と UV の両方が立っている。 */
  readonly verified: boolean;
};

/** ログインの応答 (`passkey_login`) は `response.authenticatorData`、登録の応答は `response.attestationObject` の中の authData を読む。 */
export type PasskeyKind = "assertion" | "attestation";

/** ブラウザの credential (JSON の文字列) を読む。形が違えば null。 */
export function readPasskeyResponse(kind: PasskeyKind, credential: unknown): PasskeyResponse | null {
  if (typeof credential !== "string") return null;
  try {
    const parsed = JSON.parse(credential) as { rawId?: unknown; response?: { authenticatorData?: unknown; attestationObject?: unknown } } | null;
    const encoded = kind === "assertion" ? parsed?.response?.authenticatorData : parsed?.response?.attestationObject;
    if (typeof parsed?.rawId !== "string" || parsed.rawId === "" || typeof encoded !== "string") return null;
    const bytes = Buffer.from(encoded, "base64url");
    const authData = kind === "assertion" ? bytes : authDataOf(bytes);
    const flags = authData?.[FLAGS_OFFSET];
    if (flags === undefined) return null;
    return { rawId: parsed.rawId, verified: (flags & (USER_PRESENT | USER_VERIFIED)) === (USER_PRESENT | USER_VERIFIED) };
  } catch {
    return null;
  }
}

type Head = { readonly major: number; readonly length: number; readonly next: number };

// attestationObject は CBOR の map。必要な `authData` を探すだけの読み取りで、長さ不定の項目は受け付けない
function head(data: Uint8Array, at: number): Head {
  const first = data[at];
  if (first === undefined) throw new Error("truncated");
  const major = first >> 5;
  const info = first & 0x1f;
  if (info < 24) return { major, length: info, next: at + 1 };
  if (info > 27) throw new Error("unsupported length");
  const size = 1 << (info - 24);
  let length = 0;
  for (let i = 1; i <= size; i += 1) {
    const byte = data[at + i];
    if (byte === undefined) throw new Error("truncated");
    length = length * 256 + byte;
  }
  return { major, length, next: at + 1 + size };
}

/** 項目 1 つ分を読み飛ばした位置。 */
function skip(data: Uint8Array, at: number, depth: number): number {
  if (depth > 8) throw new Error("too deep");
  const { major, length, next } = head(data, at);
  if (major === 2 || major === 3) {
    if (next + length > data.length) throw new Error("truncated");
    return next + length;
  }
  if (major === 4 || major === 5) {
    let position = next;
    for (let i = 0; i < length * (major === 5 ? 2 : 1); i += 1) position = skip(data, position, depth + 1);
    return position;
  }
  if (major === 6) return skip(data, next, depth + 1);
  return next;
}

function authDataOf(data: Uint8Array): Uint8Array | null {
  const map = head(data, 0);
  if (map.major !== 5) return null;
  let at = map.next;
  let found: Uint8Array | null = null;
  for (let i = 0; i < map.length; i += 1) {
    const key = head(data, at);
    const valueAt = skip(data, at, 0);
    const end = skip(data, valueAt, 0);
    if (key.major === 3 && new TextDecoder().decode(data.subarray(key.next, key.next + key.length)) === "authData") {
      // 同じ名前が 2 つあるものは、どちらを検証されるか分からないので受け付けない
      if (found !== null) return null;
      const value = head(data, valueAt);
      if (value.major !== 2) return null;
      found = data.subarray(value.next, value.next + value.length);
    }
    at = end;
  }
  return at === data.length ? found : null;
}
