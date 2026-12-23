import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkGuards, deploy, parseArgs } from "./heroku/deploy";

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

async function main(): Promise<void> {
  const { app, allowBranch } = parseArgs(process.argv.slice(2));
  git("fetch", "origin", "main");
  checkGuards(
    {
      porcelain: git("status", "--porcelain"),
      head: git("rev-parse", "HEAD"),
      originMain: git("rev-parse", "origin/main"),
    },
    allowBranch,
  );
  const token = execFileSync("heroku", ["auth:token"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  if (token === "") throw new Error("heroku auth:token returned nothing. Run heroku login.");
  const version = git("rev-parse", "--short", "HEAD");
  const dir = mkdtempSync(join(tmpdir(), "akici-deploy-"));
  try {
    const file = join(dir, "source.tar.gz");
    git("archive", "--format=tar.gz", "-o", file, "HEAD");
    console.log(`deploying ${version} to ${app}`);
    const { buildId } = await deploy(
      {
        fetch,
        write: (s) => process.stdout.write(s),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      },
      { app, token, archive: readFileSync(file), version },
    );
    console.log(`build ${buildId} succeeded`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
