import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests: `bun run e2e`. They drive a second, isolated instance (port 3001, data folder `.e2e-data`,
 * build folder `.next-e2e`) that is seeded fresh on every run, so `data/db.json` and the dev server on 5173 are
 * never touched. Locally the installed Chrome is used (no browser download); CI installs Playwright's Chromium.
 */
const PORT = 3001;
const local = !process.env.CI;

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  // One shared club: the tests run in file order, one at a time.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: "en-US",
    timezoneId: "Europe/Berlin",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", testIgnore: "**/phone.e2e.ts", use: { ...devices["Desktop Chrome"], ...(local ? { channel: "chrome" } : {}) } },
    // After the desktop flows: it reads the club they leave behind and only looks at layouts.
    { name: "phone", testMatch: "**/phone.e2e.ts", dependencies: ["desktop"], use: { ...devices["Pixel 7"], ...(local ? { channel: "chrome" } : {}) } },
  ],
  webServer: {
    // E2E_PROD=1 runs the same tests against a production build (`next build` + `next start`) instead of the dev server.
    command: `rm -rf .e2e-data && bun .claude/skills/seed-demo/seed.ts .e2e-data --seed 42 && ${process.env.E2E_PROD ? `bun run build && bun run start -- -p ${PORT}` : `bun run dev -- -p ${PORT}`}`,
    url: `http://localhost:${PORT}/`,
    // CRON_SECRET: a value for this throwaway instance only, so the reminder route's gate can be tested.
    env: { CHESS_DATA_DIR: ".e2e-data", NEXT_DIST_DIR: ".next-e2e", DATABASE_URL: "", CRON_SECRET: "e2e-only-0123456789abcdef" },
    reuseExistingServer: false,
    timeout: 240_000,
  },
});
