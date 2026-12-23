import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createSupervisor, FORWARDED_SIGNALS } from "./dev-supervisor";

const TSX = resolve("node_modules/tsx/dist/cli.mjs");
const VITE = resolve("node_modules/vite/bin/vite.js");

const supervisor = createSupervisor({
  spawn: (spec) => spawn(process.execPath, [spec.script, ...spec.args], { stdio: "inherit", env: process.env }),
  exit: (code) => process.exit(code),
  log: (message) => console.error(message),
});

for (const signal of FORWARDED_SIGNALS) process.on(signal, () => supervisor.forward(signal));

supervisor.launch({ name: "server", script: TSX, args: ["watch", "--clear-screen=false", "src/server/main.ts"] });
supervisor.launch({ name: "client", script: VITE, args: process.argv.slice(2) });
