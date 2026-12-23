import { createHash } from "node:crypto";

export const PROMPT_VERSION = "v6";

const TRAILING_PUNCT = new RegExp("[.,!?;:\u2026\\s]+$", "u");

export function normalizePrompt(s: string): string {
  const folded = s.normalize("NFC").replaceAll("\u0130", "i").replaceAll("I", "\u0131");
  return folded.toLocaleLowerCase("tr-TR").replace(/\s+/gu, " ").trim().replace(TRAILING_PUNCT, "").trim();
}

export function promptHash(prompt: string): string {
  return createHash("sha256").update(normalizePrompt(prompt)).digest("hex");
}
