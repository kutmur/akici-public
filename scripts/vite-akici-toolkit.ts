import { resolve } from "node:path";
import { build } from "esbuild";
import type { Plugin } from "vite";

export const TOOLKIT_MODULE = "virtual:akici-toolkit";
const RESOLVED = `\0${TOOLKIT_MODULE}`;
const ENTRY = resolve(__dirname, "../src/player/toolkit/entry.ts");

const BANNER =
  "/*! akici scene toolkit. Bundles roughjs (MIT); d3-scale, d3-shape, d3-array, d3-color, d3-format, d3-interpolate, d3-path, d3-time and d3-time-format (ISC); Lucide icons (ISC), some derived from Feather icons (MIT). See THIRD_PARTY_NOTICES.md for full licence texts. */";

export async function bundleToolkit(): Promise<{ code: string; inputs: string[] }> {
  const result = await build({
    entryPoints: [ENTRY],
    absWorkingDir: resolve(__dirname, ".."),
    banner: { js: BANNER },
    bundle: true,
    minify: true,
    format: "iife",
    platform: "browser",
    target: "es2019",
    write: false,
    metafile: true,
    legalComments: "inline",
    logLevel: "silent",
  });
  const inputs = Object.keys(result.metafile.inputs).map((p) => resolve(__dirname, "..", p));
  return { code: result.outputFiles[0].text, inputs };
}

export function akiciToolkit(): Plugin {
  return {
    name: "akici-toolkit",
    resolveId(id) {
      return id === TOOLKIT_MODULE ? RESOLVED : null;
    },
    async load(id) {
      if (id !== RESOLVED) return null;
      const { code, inputs } = await bundleToolkit();
      for (const file of inputs) this.addWatchFile(file);
      return `export default ${JSON.stringify(code)};`;
    },
  };
}
