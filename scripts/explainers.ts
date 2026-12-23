import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const EXPLAINERS_DIR = join(ROOT, "explainers");

export function explainerNames(dir = EXPLAINERS_DIR): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".xml"))
    .map((f) => f.slice(0, -4))
    .sort();
}

export function resolveExplainer(value: string, dir = EXPLAINERS_DIR): { path: string; name?: string } {
  const looksLikePath = /[\\/]/.test(value) || value.endsWith(".xml");
  const path = looksLikePath ? resolve(value) : join(dir, `${value}.xml`);
  if (!existsSync(path)) {
    const names = explainerNames(dir);
    throw new Error(`No explainer at ${path}.${names.length ? ` In explainers/: ${names.join(", ")}` : ""}`);
  }
  const inDir = resolve(dirname(path)) === resolve(dir);
  return { path, name: inDir ? basename(path, ".xml") : undefined };
}
