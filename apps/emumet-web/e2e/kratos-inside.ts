// Kratos' public API from inside the shared network namespace (the host and the browser cannot reach it):
//   docker exec -i <netns> bun e2e/kratos-inside.ts <whoami|lookup|totp>     with {"session": "<ory_kratos_session value>"|null} on stdin
// `whoami` answers {status, identityId}. `lookup` and `totp` set up a second step of the signed-in identity through the
// settings flow, as the identity's owner would; `lookup` answers the recovery codes, the TOTP secret never leaves this process.
import { createHmac } from "node:crypto";

const KRATOS = "http://127.0.0.1:14433";
const command = process.argv[2];
const { session } = (await new Response(Bun.stdin.stream()).json()) as { session: string | null };
const sessionCookie = session === null ? null : `ory_kratos_session=${session}`;

type Node = { attributes: { name?: string; id?: string; value?: string; text?: { context?: { secret?: string; secrets?: { text?: string }[] } } } };
type Flow = { id: string; ui: { nodes: Node[] }; state?: string };

async function whoami(): Promise<{ status: number; identityId: string | null }> {
  const response = await fetch(`${KRATOS}/sessions/whoami`, { headers: { Accept: "application/json", ...(sessionCookie === null ? {} : { Cookie: sessionCookie }) }, redirect: "manual" });
  const body = (await response.json().catch(() => null)) as { identity?: { id?: string } } | null;
  return { status: response.status, identityId: body?.identity?.id ?? null };
}

async function settingsFlow(): Promise<{ submit: (body: Record<string, unknown>) => Promise<Flow>; flow: Flow }> {
  if (sessionCookie === null) throw new Error("a session is required");
  const created = await fetch(`${KRATOS}/self-service/settings/browser`, { headers: { Accept: "application/json", Cookie: sessionCookie } });
  if (created.status !== 200) throw new Error(`settings flow: ${created.status}`);
  const cookies = created.headers.getSetCookie().map((value) => value.split(";")[0]);
  const flow = (await created.json()) as Flow;
  const csrfToken = flow.ui.nodes.find((node) => node.attributes.name === "csrf_token")?.attributes.value;
  const submit = async (body: Record<string, unknown>): Promise<Flow> => {
    const response = await fetch(`${KRATOS}/self-service/settings?flow=${flow.id}`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", Cookie: [sessionCookie, ...cookies].join("; ") },
      body: JSON.stringify({ ...body, csrf_token: csrfToken }),
    });
    if (response.status !== 200) throw new Error(`settings ${String(body["method"])}: ${response.status}`);
    return (await response.json()) as Flow;
  };
  return { submit, flow };
}

function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

async function run(): Promise<unknown> {
  if (command === "whoami") return whoami();
  if (command === "lookup") {
    const { submit } = await settingsFlow();
    const generated = await submit({ method: "lookup_secret", lookup_secret_regenerate: true });
    const codes = generated.ui.nodes.find((node) => node.attributes.id === "lookup_secret_codes")?.attributes.text?.context?.secrets?.map((entry) => entry.text ?? "") ?? [];
    if (codes.length === 0) throw new Error("no recovery codes were generated");
    await submit({ method: "lookup_secret", lookup_secret_confirm: true });
    return { codes };
  }
  if (command === "totp") {
    const { submit, flow } = await settingsFlow();
    const secret = flow.ui.nodes.find((node) => node.attributes.id === "totp_secret_key")?.attributes.text?.context?.secret;
    if (!secret) throw new Error("no TOTP secret in the settings flow");
    await submit({ method: "totp", totp_code: totp(secret) });
    return { ok: true };
  }
  throw new Error(`unknown command: ${command}`);
}

console.log(JSON.stringify(await run()));
