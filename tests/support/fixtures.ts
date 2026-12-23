import { readFileSync } from "node:fs";

export const loadExplainerXml = (name: string): string =>
  readFileSync(new URL(`../../explainers/${name}.xml`, import.meta.url), "utf8");
