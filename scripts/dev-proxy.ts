import { DEV_API_PORT, SERVER_PATH_PREFIXES } from "../src/shared/server-paths";

export interface ProxyEntry {
  target: string;
  changeOrigin: false;
  ws: false;
}

export function proxyKey(prefix: string): string {
  return `^${prefix}(?:/|$)`;
}

export function devApiTarget(env: NodeJS.ProcessEnv = process.env): string {
  const port = Number.parseInt(env.API_PORT ?? "", 10);
  return `http://localhost:${Number.isInteger(port) && port > 0 ? port : DEV_API_PORT}`;
}

export function buildDevProxy(env: NodeJS.ProcessEnv = process.env): Record<string, ProxyEntry> {
  const target = devApiTarget(env);
  return Object.fromEntries(SERVER_PATH_PREFIXES.map((p) => [proxyKey(p), { target, changeOrigin: false, ws: false }]));
}
