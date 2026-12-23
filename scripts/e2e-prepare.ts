import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

const dir = process.argv[2];
const dev = process.argv[3] === "--dev";
if (!dir || !/^out\/e2e[A-Za-z0-9_-]*$/.test(dir)) {
  console.error("usage: e2e-prepare <out/e2e...>");
  process.exit(2);
}
if (!dev && (!existsSync(resolve("dist-server/main.js")) || !existsSync(resolve("dist/client/index.html")))) {
  console.error(
    "e2e: no production build (dist/client, dist-server/). Run `npm run test:e2e`, or `npm run build` first.",
  );
  process.exit(1);
}
await rm(resolve(dir), { recursive: true, force: true });
