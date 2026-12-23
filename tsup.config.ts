import { cp } from "node:fs/promises";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    main: "src/server/main.ts",
    migrate: "src/server/db/migrate-cli.ts",
    "backfill-private-artifacts": "scripts/backfill-private-artifacts.ts",
    instrument: "src/server/observability/instrument.ts",
  },
  outDir: "dist-server",
  format: "esm",
  platform: "node",
  target: "node22",
  bundle: true,
  sourcemap: true,
  clean: true,
  splitting: true,
  dts: false,

  external: ["playwright-core"],
  async onSuccess() {
    await cp("drizzle", "dist-server/drizzle", { recursive: true });
    await cp("drizzle-contract", "dist-server/drizzle-contract", { recursive: true });
  },
});
