// Opens registration through Emumet's admin API, as an administrator would (docs/registration-enforcement.md): a real
// mail to the canary mailbox verifies the email protection, Emumet's own probe proves Kratos' hook, then the gate is
// opened. Nothing is written to the database.
import type { Browser } from "@playwright/test";
import { expect } from "./audit.ts";
import { EMUMET, createIdentity, grantInstanceRole, rand, sleep } from "./stack.ts";
import { kratosLogin, ownerToken } from "./world.ts";

type Gate = { revision: number; accepting: boolean; observation: { enforcement_verified: boolean } };

export async function openRegistration(browser: Browser): Promise<void> {
  const context = await browser.newContext({ locale: "ja-JP" });
  try {
    const page = await context.newPage();
    const email = `regadm-${rand()}@u3-e2e.example`;
    await createIdentity(email);
    await kratosLogin(page, email);
    const headers = { Authorization: `Bearer ${await ownerToken(page)}`, "Content-Type": "application/json" };
    const me = await fetch(`${EMUMET}/api/v1/me`, { headers });
    expect(me.status).toBe(200);
    await grantInstanceRole(((await me.json()) as { account_id: string }).account_id, "admins");

    const api = `${EMUMET}/api/v1/admin/registration-gate`;
    const gate = async (): Promise<Gate> => {
      const response = await fetch(api, { headers });
      expect(response.status).toBe(200);
      return (await response.json()) as Gate;
    };
    if ((await gate()).accepting) return;
    const verified = await fetch(`${api}/protections/email/verify`, { method: "POST", headers, body: "{}" });
    expect(verified.status).toBe(200);
    // The probe runs every 30 seconds.
    for (let tries = 0; !(await gate()).observation.enforcement_verified; tries += 1) {
      expect(tries, "Emumet's probe did not prove the registration hook").toBeLessThan(90);
      await sleep(1_000);
    }
    const state = await gate();
    if (!state.accepting) {
      const opened = await fetch(`${api}/open`, { method: "POST", headers, body: JSON.stringify({ revision: state.revision }) });
      expect(opened.status, await opened.clone().text()).toBe(200);
    }
    expect((await gate()).accepting).toBe(true);
  } finally {
    await context.close();
  }
}
