import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ALLOWLIST: string[] = [
  "src/web/i18n/",
  "src/app/main.ts",
  "src/app/format.ts",
  "src/app/fullscreen.ts",
  "src/app/page.css",
  "src/app/stage.css",
  "src/app/player-page.ts",
  "src/app/home/",
  "src/author/",
  "src/markup/",
  "src/player/",
  "src/timeline/",
  "src/server/config.ts",
  "scripts/author.ts",
  "scripts/export.ts",
  "scripts/export/",
  "scripts/evren/",
];

const root = process.cwd();
const bad: string[] = [];

function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx|css|html)$/.test(name)) scan(p);
  }
}

function scan(file: string): void {
  const rel = relative(root, file).split("\\").join("/");
  if (ALLOWLIST.some((a) => (a.endsWith("/") ? rel.startsWith(a) : rel === a))) return;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      // eslint-disable-next-line no-control-regex
      if (/[^\x00-\x7F]/.test(line)) bad.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
}

walk(join(root, "src"));
walk(join(root, "scripts"));

if (bad.length) {
  console.error(`Non-ASCII characters found (${bad.length}):\n${bad.join("\n")}`);
  process.exit(1);
}
console.log("check:ascii ok");
