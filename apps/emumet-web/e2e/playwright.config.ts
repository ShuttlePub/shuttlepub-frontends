import { defineConfig } from "@playwright/test";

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
    baseURL: process.env.E2E_BFF_ORIGIN ?? "http://127.0.0.1:3000",
    locale: "ja-JP",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {},
  },
});
