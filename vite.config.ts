import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { buildDevProxy } from "./scripts/dev-proxy";
import { akiciToolkit } from "./scripts/vite-akici-toolkit";
import { voicePreviews } from "./scripts/vite-voice-previews";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    akiciToolkit(),
    voicePreviews({ dir: resolve(__dirname, "public/voice-previews") }),
  ],
  server: {
    proxy: buildDevProxy(),
    watch: { ignored: ["**/out/**", "**/dist/**", "**/dist-server/**"] },
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    copyPublicDir: false,
    rollupOptions: {
      input: { main: resolve(__dirname, "index.html"), studio: resolve(__dirname, "studio.html") },
    },
  },
  test: {
    environment: "node",

    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ["tests/**/*.test.ts"],

    setupFiles: process.env.LIVE ? ["tests/live/setup.ts"] : [],

    exclude: ["node_modules/**", "tests/e2e/**", ...(process.env.LIVE ? [] : ["tests/live/**"])],
  },
} as Parameters<typeof defineConfig>[0]);
