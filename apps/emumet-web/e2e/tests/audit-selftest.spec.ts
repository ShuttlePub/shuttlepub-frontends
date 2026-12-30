import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "../support/audit.ts";
import { newLinkClient } from "../support/stack.ts";

// FB-1 (c): the audit itself. A request to a port nothing registered is a violation, from the test's own context and from a
// context the test makes; a registered callback is not.
test.describe("ブラウザの宛先の監査", () => {
  test("登録していない port は違反になる (browser.newContext も)。登録した callback は通る", async ({ page, browser, audit }) => {
    const server = createServer((_, response) => {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end('<!doctype html><link rel="icon" href="data:,"><title>unregistered</title>');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const context = await browser.newContext();
    const client = await newLinkClient();
    try {
      await page.goto(`${origin}/first`);
      await (await context.newPage()).goto(`${origin}/second`);
      await expect.poll(() => audit.consumeViolations()).toEqual([`${origin}/first`, `${origin}/second`]);
      await page.goto(`${client.redirectUri}?code=x`);
      await client.nextCallback();
    } finally {
      client.close();
      await context.close();
      server.close();
    }
  });
});
