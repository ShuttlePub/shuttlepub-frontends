// Passkeys of the real E2E: Chromium's virtual authenticator (CDP), the screen that adds a passkey, and what Kratos and
// Emumet keep of it.
import { execFileSync } from "node:child_process";
import type { Page } from "@playwright/test";
import { expect } from "./audit.ts";
import { KRATOS_ADMIN, PG_CONTAINER } from "./stack.ts";

/** What another virtual authenticator needs to answer for a passkey (a throw-away key of the test). */
export type PasskeyCredential = {
  readonly credentialId: string;
  readonly isResidentCredential: boolean;
  readonly rpId?: string;
  readonly privateKey: string;
  readonly userHandle?: string;
  readonly signCount: number;
};

export type Authenticator = {
  readonly remove: () => Promise<void>;
  readonly credentials: () => Promise<PasskeyCredential[]>;
  readonly add: (credential: PasskeyCredential) => Promise<void>;
};

/**
 * A platform authenticator of this tab that answers by itself. `uv: false`: it cannot verify the user. `presence: false`:
 * nobody touches it, so the browser's passkey dialog stays open.
 */
export async function addAuthenticator(page: Page, { uv = true, presence = true }: { uv?: boolean; presence?: boolean } = {}): Promise<Authenticator> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: uv, isUserVerified: uv, automaticPresenceSimulation: presence },
  });
  return {
    credentials: async () =>
      (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.map(({ credentialId, isResidentCredential, rpId, privateKey, userHandle, signCount }) => ({
        credentialId,
        isResidentCredential,
        rpId,
        privateKey,
        userHandle,
        signCount,
      })),
    add: async (credential) => {
      await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: { ...credential } });
    },
    remove: async () => {
      await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
      await cdp.detach();
    },
  };
}

/** C-62 → C-64: decides the name, then lets the authenticator answer (the page is on /signup/passkey). */
export async function addPasskeyOnScreen(page: Page, name: string): Promise<void> {
  await page.locator("#passkey-name").fill(name);
  await page.getByRole("button", { name: "登録を始める", exact: true }).click();
  await expect(page.getByRole("heading", { name: "アカウントができました" })).toBeVisible();
  await expect(page.locator("dl")).toContainText(name);
}

/** The Kratos identities that sign in with this address. */
export async function identityIds(email: string): Promise<string[]> {
  const response = await fetch(`${KRATOS_ADMIN}/admin/identities?credentials_identifier=${encodeURIComponent(email)}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { id: string }[]).map((identity) => identity.id);
}

/** The credential ids (unpadded base64url) of the identity's passkeys in Kratos. */
export async function kratosPasskeys(identityId: string): Promise<string[]> {
  const response = await fetch(`${KRATOS_ADMIN}/admin/identities/${identityId}?include_credential=passkey`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { credentials?: { passkey?: { config?: { credentials?: { id: string }[] } } } };
  return (body.credentials?.passkey?.config?.credentials ?? []).map((credential) => Buffer.from(credential.id, "base64").toString("base64url"));
}

/** Emumet's names of the identity's passkeys. */
export function passkeyNames(identityId: string): { credentialId: string; name: string }[] {
  if (!/^[0-9a-f-]{36}$/.test(identityId)) throw new Error(`not an identity id: ${identityId}`);
  const sql = "SELECT coalesce(json_agg(json_build_object('credentialId', credential_id, 'name', name) ORDER BY created_at), '[]') FROM passkey_names WHERE identity_id = :'identity';";
  const out = execFileSync("docker", ["exec", "-i", PG_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-v", `identity=${identityId}`, "-tA"], { input: sql, encoding: "utf8" });
  return JSON.parse(out.trim()) as { credentialId: string; name: string }[];
}
