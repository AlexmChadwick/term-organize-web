import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 40_000 },
  fullyParallel: false,
  retries: 0,
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:43123",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 5"] } },
  ],
  webServer: {
    command: process.env.PLAYWRIGHT_PRODUCTION ? "npm start" : "npm run dev",
    url: "http://127.0.0.1:43123",
    reuseExistingServer: !process.env.PLAYWRIGHT_PRODUCTION,
    timeout: 180_000,
  },
});
