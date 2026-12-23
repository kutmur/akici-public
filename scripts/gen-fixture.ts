import { readFileSync, writeFileSync } from "node:fs";

function asciiJson(value: string): string {
  return JSON.stringify(value).replace(
    /[\u0080-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

const dir = new URL("../src/server/fakes/", import.meta.url);
const xml = readFileSync(new URL("fixture-explainer.xml", dir), "utf8");
writeFileSync(new URL("fixture-explainer.ts", dir), `export const FIXTURE_EXPLAINER_XML = ${asciiJson(xml)};\n`);
