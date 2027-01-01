import { defineConfig, devices } from "@playwright/test";

const serverDir = process.env.PLAYWRIGHT_SERVER_DIR;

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
    command: serverDir ? "node server.js" : "npm run dev",
    cwd: serverDir,
    env: serverDir ? { HOSTNAME: "127.0.0.1", PORT: "43123" } : undefined,
    url: "http://127.0.0.1:43123",
    reuseExistingServer: !serverDir,
    timeout: 180_000,
  },
});
