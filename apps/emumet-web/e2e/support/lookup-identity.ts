// Second steps of a test identity, set up through Kratos' settings flow from inside the shared namespace (the browser
// context must hold the identity's Kratos session).
import type { BrowserContext } from "@playwright/test";
import { insideKratos } from "./stack.ts";
import { kratosSessionValue } from "./world.ts";

/** Recovery codes become the identity's second step. Returns the codes. */
export async function setUpRecoveryCodes(context: BrowserContext): Promise<string[]> {
  return (insideKratos("lookup", await kratosSessionValue(context)) as { codes: string[] }).codes;
}

/** An authenticator app becomes the identity's second step. */
export async function setUpTotp(context: BrowserContext): Promise<void> {
  insideKratos("totp", await kratosSessionValue(context));
}
