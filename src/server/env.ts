import { resolve } from "node:path";
import { config as dotenvConfig } from "dotenv";

export interface LoadDotenvOptions {
  cwd?: string;

  env?: NodeJS.ProcessEnv;
}

export function loadDotenvFiles(opts: LoadDotenvOptions = {}): void {
  const env = opts.env ?? process.env;
  if (env.SKIP_DOTENV === "1") return;
  const cwd = opts.cwd ?? process.cwd();

  dotenvConfig({
    path: [resolve(cwd, ".env.local"), resolve(cwd, ".env")],
    override: false,

    processEnv: env as Record<string, string>,
  });
}
