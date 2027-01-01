// Which URLs the browser may request (D134). Every spec imports `test` from here: every browser context of a test, also the
// ones the test makes itself, is watched, and a request outside the list fails the test. Requests made by the test's own
// API clients (page.request, request.newContext) are not the browser's and are not watched.
import { test as base, expect, type BrowserContext } from "@playwright/test";

export { expect };

const BFF_ORIGIN = process.env.E2E_BFF_ORIGIN ?? "http://localhost:3000";
const HYDRA_ORIGIN = "http://127.0.0.1:14444";
const EMUMET_ORIGIN = "http://localhost:18080";

/** The callback origins of the test clients that are open now (support/stack.ts startCallbackServer). */
const callbacks = new Set<string>();

export function registerCallback(origin: string): () => void {
  callbacks.add(origin);
  return () => void callbacks.delete(origin);
}

function allowed(address: string, extra: ReadonlySet<string>): boolean {
  const url = new URL(address);
  // Not the network.
  if (url.protocol === "data:" || url.protocol === "about:" || url.protocol === "blob:") return true;
  if (url.origin === BFF_ORIGIN || url.origin === HYDRA_ORIGIN) return true;
  if (url.origin === EMUMET_ORIGIN) return url.pathname === "/oauth2/login" || url.pathname === "/favicon.ico";
  if (callbacks.has(url.origin)) return url.pathname === "/callback" || url.pathname === "/favicon.ico";
  return extra.has(url.origin);
}

export type Audit = {
  /** One more origin this test may use (the mock BFF of AE-R). */
  allowOrigin(origin: string): void;
  /** A request this test makes on purpose to show that it goes nowhere (kratos-unreachable). */
  expectBlocked(url: string): void;
  /** The violations so far, taken out of the list (the self test of the audit). */
  consumeViolations(): string[];
};

export const test = base.extend<{ audit: Audit }>({
  audit: [
    async ({ context, browser }, use) => {
      const violations: string[] = [];
      const extra = new Set<string>();
      const blocked = new Set<string>();
      const watched = new WeakSet<BrowserContext>();
      const watch = (target: BrowserContext): void => {
        if (watched.has(target)) return;
        watched.add(target);
        target.on("request", (request) => {
          if (!blocked.has(request.url()) && !allowed(request.url(), extra)) violations.push(request.url());
        });
      };
      watch(context);
      const newContext = browser.newContext;
      const newPage = browser.newPage;
      browser.newContext = async (options) => {
        const made = await newContext.call(browser, options);
        watch(made);
        return made;
      };
      browser.newPage = async (options) => {
        const made = await newPage.call(browser, options);
        watch(made.context());
        return made;
      };
      try {
        await use({
          allowOrigin: (origin) => void extra.add(origin),
          expectBlocked: (url) => void blocked.add(new URL(url).href),
          consumeViolations: () => violations.splice(0),
        });
      } finally {
        browser.newContext = newContext;
        browser.newPage = newPage;
      }
      expect(violations, "browser requests outside the allowlist").toEqual([]);
    },
    { auto: true },
  ],
});
