import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// real-totp (D145) runs only with E2E_TOTP_MODE=auto (in the isolated runner, after the runner's smoke) or manual. Its
// identity is prepared by real-totp-holder, on the host only (run.sh does it for the runner).
const totpMode = process.env.E2E_TOTP_MODE ?? "off";
const inRunner = process.env.E2E_TOTP_RUNNER === "1";
const realTotp = totpMode !== "off" && existsSync(new URL("./tests/real-totp", import.meta.url));

export default defineConfig({
  testDir: "./tests",
  timeout: 180_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // Relative to this directory (e2e/), where the CI artifact step looks for it. run.sh sets one folder per phase.
  reporter: [["list"], ["html", { outputFolder: process.env.E2E_REPORT_DIR ?? "playwright-report", open: "never" }]],
  outputDir: "test-results/artifacts",
  expect: { timeout: 15_000 },
  use: {
    baseURL: process.env.E2E_BFF_ORIGIN ?? "http://localhost:3000",
    locale: "ja-JP",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {},
  },
  projects: [
    // testIgnore is matched against the absolute path: a bare "runner/**" also matches a checkout under /home/runner/ (GitHub).
    ...(inRunner ? [{ name: "runner", testDir: "./tests/runner" }] : [{ name: "chromium", testIgnore: ["**/e2e/tests/real-totp*/**", "**/e2e/tests/runner/**"] }]),
    ...(realTotp && !inRunner ? [{ name: "real-totp-holder", testDir: "./tests/real-totp-holder" }] : []),
    ...(realTotp ? [{ name: "real-totp", testDir: "./tests/real-totp", dependencies: [inRunner ? "runner" : "real-totp-holder"], use: { headless: totpMode !== "manual" } }] : []),
  ],
});
