import { defineConfig, devices } from "@playwright/test";

const PORT_BASE = Number(process.env.E2E_PORT_BASE ?? 5178);

const postgres = process.env.E2E_DATABASE_URL
  ? `DATABASE_URL=${JSON.stringify(process.env.E2E_DATABASE_URL)} RUN_MIGRATIONS_ON_BOOT=1 DATABASE_SSL=false`
  : "PGLITE_MEMORY=1";

function server(
  port: number,
  promptCache: "0" | "1",
  dataDir: string,
  db: string,
  extraEnv = "",
): { command: string; url: string; reuseExistingServer: false; timeout: number } {
  return {
    command:
      `npx vite-node scripts/e2e-prepare.ts ${dataDir} && PORT=${port} NODE_ENV=production ALLOW_FAKE_AUTH=1 SKIP_DOTENV=1 FAKE_VENDORS=1 ${db} QUOTA_DAILY=3 AKICI_PROMPT_CACHE=${promptCache} ${extraEnv}` +
      "ADMIN_USER_IDS=e2e-admin RATE_LIMIT_PER_IP_PER_MIN=1000 RATE_LIMIT_JOBS_PER_IP_PER_HOUR=1000 GALLERY_PER_IP_PER_MINUTE=100000 " +
      `STORAGE_DRIVER=local DATA_DIR=${dataDir} npm start`,
    url: `http://localhost:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 180_000,
  };
}

const mobileUse = (descriptor: (typeof devices)[string], baseURL: string) => ({
  viewport: descriptor.viewport,
  userAgent: descriptor.userAgent,
  deviceScaleFactor: descriptor.deviceScaleFactor,
  isMobile: true,
  hasTouch: true,
  baseURL,
});

const DEV_API_PORT = PORT_BASE + 12;
const DEV_CLIENT_PORT = PORT_BASE + 13;
const DEV_DATA_DIR = "out/e2e-dev";

function devServer(): { command: string; url: string; reuseExistingServer: false; timeout: number } {
  return {
    command:
      `npx vite-node scripts/e2e-prepare.ts ${DEV_DATA_DIR} --dev && API_PORT=${DEV_API_PORT} SKIP_DOTENV=1 FAKE_VENDORS=1 ALLOW_FAKE_AUTH=1 PGLITE_MEMORY=1 QUOTA_DAILY=20 ` +
      "ADMIN_USER_IDS=e2e-admin RATE_LIMIT_PER_IP_PER_MIN=1000 RATE_LIMIT_JOBS_PER_IP_PER_HOUR=1000 GALLERY_PER_IP_PER_MINUTE=100000 " +
      `STORAGE_DRIVER=local DATA_DIR=${DEV_DATA_DIR} npm run dev:server`,
    url: `http://localhost:${DEV_API_PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 180_000,
  };
}

function devClient(): { command: string; url: string; reuseExistingServer: false; timeout: number } {
  return {
    command: `API_PORT=${DEV_API_PORT} npm run dev:client -- --port ${DEV_CLIENT_PORT} --strictPort`,
    url: `http://localhost:${DEV_CLIENT_PORT}/`,
    reuseExistingServer: false,
    timeout: 180_000,
  };
}

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",

  use: { channel: "chrome", headless: true, reducedMotion: "reduce" },

  projects: [
    {
      name: "main",
      testIgnore: /(gallery|dev-smoke|model-capped|theme-error|contrast-guard)\.spec\.ts|\.mobile\.spec\.ts/,
      use: { baseURL: `http://localhost:${PORT_BASE}` },
    },
    { name: "gallery", testMatch: /gallery\.spec\.ts/, use: { baseURL: `http://localhost:${PORT_BASE + 1}` } },
    { name: "capped", testMatch: /model-capped\.spec\.ts/, use: { baseURL: `http://localhost:${PORT_BASE + 2}` } },
    {
      name: "mobile-iphone",
      testMatch: /(model-picker|voice)\.mobile\.spec\.ts/,
      use: mobileUse(devices["iPhone 13"], `http://localhost:${PORT_BASE}`),
    },
    {
      name: "mobile-pixel",
      testMatch: /(model-picker|voice)\.mobile\.spec\.ts/,
      use: mobileUse(devices["Pixel 7"], `http://localhost:${PORT_BASE}`),
    },
    {
      name: "mobile-iphone-capped",
      testMatch: /model-capped\.mobile\.spec\.ts/,
      use: mobileUse(devices["iPhone 13"], `http://localhost:${PORT_BASE + 2}`),
    },
    {
      name: "mobile-pixel-capped",
      testMatch: /model-capped\.mobile\.spec\.ts/,
      use: mobileUse(devices["Pixel 7"], `http://localhost:${PORT_BASE + 2}`),
    },
    {
      name: "dev",
      testMatch: /(scene-check|dev-smoke|theme-error|contrast-guard)\.spec\.ts/,
      use: { baseURL: `http://localhost:${DEV_CLIENT_PORT}` },
    },
  ],
  webServer: [
    server(PORT_BASE, "0", "out/e2e", postgres),
    server(PORT_BASE + 1, "1", "out/e2e-gallery", "PGLITE_MEMORY=1"),
    server(PORT_BASE + 2, "0", "out/e2e-capped", "PGLITE_MEMORY=1", "SPEND_CAP_USD_DAILY=0 "),
    devServer(),
    devClient(),
  ],
});
