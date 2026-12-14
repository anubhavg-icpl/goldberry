// goldberry template: adapt every [...] bracket; delete this comment when done
import { defineConfig } from "@playwright/test";

// `retries` is deliberately absent (0). A flaky pass is a hidden failure and a retry
// hides it: P4 says two failed fix attempts park the run for a human, so the first
// result must be the true result. Fix the cause; never add retries.
export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  fullyParallel: false,
  reporter: [["list"], ["json", { outputFile: "gold/runs/playwright.json" }]],
  use: {
    baseURL: process.env.GOLDBERRY_BASE_URL ?? "http://localhost:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
