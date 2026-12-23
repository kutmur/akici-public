import type { NarrationMode } from "../core/narration-mode.js";
import { lintExplainer, type LintOptions } from "../markup/lint";
import { parseExplainer } from "../markup/parse";
import type { LlmClient, LlmProgress } from "../core/ports";
import { normalizeMarkup } from "./normalize";
import { createAuthorPrompt, createErrorRecoveryPrompt } from "./prompt.js";

export interface GenerateOptions {
  onProgress?: (p: LlmProgress) => void;
  signal?: AbortSignal;
}

export async function generateExplainerXml(
  llm: LlmClient,
  prompt: string,
  opts: GenerateOptions = {},
): Promise<string> {
  const res = await llm.complete(
    { messages: createAuthorPrompt(prompt), temperature: 0.7 },
    { signal: opts.signal, onProgress: opts.onProgress },
  );
  return cleanXml(res.content);
}

export function cleanXml(xml: string): string {
  xml = xml.replace(/```xml\s*/g, "");
  xml = xml.replace(/```\s*/g, "");

  xml = xml.trim();

  if (!xml.startsWith("<")) {
    const firstTag = xml.indexOf("<");
    if (firstTag > 0) {
      xml = xml.substring(firstTag);
    }
  }

  return xml;
}

export interface Validation {
  valid: boolean;
  error?: string;
  errors: string[];
  warnings: string[];
}

export function validateXml(xml: string, opts: LintOptions = {}): Validation {
  try {
    const ex = parseExplainer(xml);
    if (!ex.slides.length) {
      const error = "No slides found (expected <item> elements)";
      return { valid: false, error, errors: [error], warnings: [] };
    }
    const issues = lintExplainer(ex, opts);
    const fmt = (i: { slide: string; message: string }) => `[${i.slide}] ${i.message}`;
    const errors = issues.filter((i) => i.level === "error").map(fmt);
    const warnings = issues.filter((i) => i.level === "warning").map(fmt);
    if (errors.length)
      return { valid: false, error: `${errors.length} markup error(s):\n  ${errors.join("\n  ")}`, errors, warnings };
    return { valid: true, errors: [], warnings };
  } catch (error) {
    return { valid: false, error: String(error), errors: [String(error)], warnings: [] };
  }
}

export interface CheckedXml extends Validation {
  xml: string;
}

export function checkXml(raw: string, opts: LintOptions = {}): CheckedXml {
  const xml = normalizeMarkup(cleanXml(raw));
  return { xml, ...validateXml(xml, opts) };
}

export async function repairXml(
  llm: LlmClient,
  first: CheckedXml,
  attempts = 2,
  log: (msg: string) => void = () => {},
  signal?: AbortSignal,
  onRound?: (round: number, xml: string) => void,
  mode?: NarrationMode,
): Promise<CheckedXml> {
  let best = first;
  let current = first;
  onRound?.(0, first.xml);

  let previous = errorKey(first);

  for (let i = 1; i <= attempts && !current.valid; i++) {
    log(`Repair attempt ${i}/${attempts}: ${current.errors.length} error(s), ${current.warnings.length} warning(s)`);
    const reply = await llm.complete(
      {
        messages: createErrorRecoveryPrompt(current.errors, current.xml, current.warnings, mode),
        temperature: 0.2,
      },
      { signal },
    );
    onRound?.(i, reply.content);
    current = checkXml(reply.content);
    const score = (c: CheckedXml) => c.errors.length * 1000 + c.warnings.length;
    if (score(current) < score(best)) best = current;
    const key = errorKey(current);
    if (!current.valid && key === previous) {
      log(`Repair attempt ${i}/${attempts}: same errors as before, stopping early`);
      break;
    }
    previous = key;
  }
  return best;
}

function errorKey(c: CheckedXml): string {
  return [...c.errors].sort().join("\n");
}
