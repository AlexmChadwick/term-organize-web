import { defineConfig, devices } from "@playwright/test";

const standalone = process.env.PLAYWRIGHT_STANDALONE === "1";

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
  webServer: process.env.PLAYWRIGHT_BASE_URL ? undefined : {
    command: standalone ? "node .next/standalone/server.js" : "npm run dev",
    env: { PORT: "43123", HOSTNAME: "127.0.0.1" },
    url: "http://127.0.0.1:43123",
    reuseExistingServer: !standalone,
    timeout: 180_000,
  },
});
