import { defineConfig } from "@playwright/test";

const PORT = 5180;
const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
const TURNSTILE_TEST_SECRET_KEY = "1x0000000000000000000000000000000AA";
const DATA_DIR = "out/e2e-clerk";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `e2e-clerk: ${name} is required. Set CLERK_TEST_PUBLISHABLE_KEY (pk_test_...), CLERK_TEST_SECRET_KEY (sk_test_...), E2E_CLERK_USER_EMAIL, E2E_CLERK_ADMIN_EMAIL and E2E_CLERK_ADMIN_USER_ID (user_...) for a Clerk development instance.`,
    );
  }
  return value;
}

interface ClerkE2eEnv {
  publishableKey: string;
  secretKey: string;
  adminUserId: string;
}

function resolveEnv(): ClerkE2eEnv {
  const publishableKey = requireEnv("CLERK_TEST_PUBLISHABLE_KEY");
  const secretKey = requireEnv("CLERK_TEST_SECRET_KEY");
  requireEnv("E2E_CLERK_USER_EMAIL");
  requireEnv("E2E_CLERK_ADMIN_EMAIL");
  const adminUserId = requireEnv("E2E_CLERK_ADMIN_USER_ID");
  if (!/^user_[A-Za-z0-9]+$/.test(adminUserId)) {
    throw new Error("e2e-clerk: E2E_CLERK_ADMIN_USER_ID must look like user_...");
  }
  if (!publishableKey.startsWith("pk_test_")) {
    throw new Error(
      "e2e-clerk: CLERK_TEST_PUBLISHABLE_KEY must be a development key (pk_test_...); live keys are refused.",
    );
  }
  if (!secretKey.startsWith("sk_test_")) {
    throw new Error("e2e-clerk: CLERK_TEST_SECRET_KEY must be a development key (sk_test_...); live keys are refused.");
  }
  return { publishableKey, secretKey, adminUserId };
}

const listing = process.argv.includes("--list");
const env = listing ? { publishableKey: "", secretKey: "", adminUserId: "" } : resolveEnv();

if (!listing) {
  process.env.CLERK_PUBLISHABLE_KEY = env.publishableKey;
  process.env.CLERK_SECRET_KEY = env.secretKey;
}

export default defineConfig({
  testDir: "tests/e2e-clerk",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",

  use: { channel: "chrome", headless: true, reducedMotion: "reduce", baseURL: `http://localhost:${PORT}` },

  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/ },
    { name: "clerk", testMatch: /clerk\.spec\.ts/, dependencies: ["setup"] },
  ],

  webServer: {
    command: `npx vite-node scripts/e2e-prepare.ts ${DATA_DIR} && npm start`,
    env: {
      PORT: String(PORT),
      NODE_ENV: "development",
      SKIP_DOTENV: "1",
      PGLITE_MEMORY: "1",
      FAKE_VENDORS: "1",
      AUTH_MODE: "clerk",
      CLERK_PUBLISHABLE_KEY: env.publishableKey,
      CLERK_SECRET_KEY: env.secretKey,
      ADMIN_USER_IDS: env.adminUserId,
      QUOTA_DAILY: "5",
      TURNSTILE_SITE_KEY: TURNSTILE_TEST_SITE_KEY,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_KEY,
      RATE_LIMIT_PER_IP_PER_MIN: "1000",
      RATE_LIMIT_JOBS_PER_IP_PER_HOUR: "1000",
      GALLERY_PER_IP_PER_MINUTE: "100000",
      STORAGE_DRIVER: "local",
      DATA_DIR,
    },
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
