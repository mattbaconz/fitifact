import { defineConfig, devices } from "@playwright/test";

const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./test",
  testMatch: "*.spec.ts",
  forbidOnly: CI,
  fullyParallel: true,
  workers: CI ? 2 : 4,
  // Some tests change three large photos in a row, which takes Firefox over 30 seconds on GitHub's machines.
  timeout: 120_000,
  use: { baseURL: "http://127.0.0.1:4174", trace: "retain-on-failure" },
  projects: [
    // Outside CI this uses the Chrome that is already installed. The other two need
    // `npx playwright install firefox webkit` once.
    { name: "chromium", use: { ...devices["Desktop Chrome"], channel: CI ? undefined : "chrome" } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: { command: "node test/server.mjs", port: 4174, reuseExistingServer: !CI },
});
