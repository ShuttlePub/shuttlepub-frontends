// AU-3 with an authenticator app (D145). The second step can only be set up through Kratos' public API, which the TOTP
// runner cannot reach: the identity is prepared from the host (a passkey on the real screen, then the app), and the runner
// gets the passkey for its own virtual authenticator.
import type { Page } from "@playwright/test";
import { setUpTotp } from "./lookup-identity.ts";
import { addAuthenticator, addPasskeyOnScreen, type PasskeyCredential } from "./passkey.ts";
import { createIdentity, rand } from "./stack.ts";
import { kratosLogin, spaLogin } from "./world.ts";

export type TotpHolder = { readonly email: string; readonly identityId: string; readonly credential: PasskeyCredential };

/** Where run.sh (or a run by hand) leaves the holder for the real-totp tests on the host. */
export const holderFile = process.env.E2E_TOTP_HOLDER_FILE ?? new URL("../test-results/totp-holder.json", import.meta.url).pathname;

export async function prepareTotpHolder(page: Page): Promise<TotpHolder> {
  const email = `au3t-${rand()}@u3-e2e.example`;
  const identityId = await createIdentity(email);
  await kratosLogin(page, email);
  await spaLogin(page);
  const authenticator = await addAuthenticator(page);
  await page.goto("/signup/passkey");
  await addPasskeyOnScreen(page, "AU-3 TOTP");
  const credentials = await authenticator.credentials();
  if (credentials.length !== 1) throw new Error(`the authenticator holds ${credentials.length} passkeys`);
  await setUpTotp(page.context());
  return { email, identityId, credential: credentials[0] as PasskeyCredential };
}
