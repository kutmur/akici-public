import { z } from "zod";

export interface ModelCard {
  contextLength?: number;

  maxOutputTokens?: number;

  supported: ReadonlySet<string>;
}

export interface DesiredParams {
  thinking?: boolean;
  reasoningEffort?: string;
  seed?: number;
  stop?: string[];
  responseFormat?: { type: "json_object" | "text" };

  streamUsage?: boolean;
}

const looseRecord = z.record(z.string(), z.unknown());

function asRecord(v: unknown): Record<string, unknown> | undefined {
  const r = looseRecord.safeParse(v);
  return r.success ? r.data : undefined;
}

function positiveInt(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
}

function collectNames(v: unknown, into: Set<string>): void {
  if (Array.isArray(v)) {
    for (const item of v) {
      if (typeof item === "string") into.add(item.toLowerCase());
      else {
        const name = asRecord(item)?.name;
        if (typeof name === "string") into.add(name.toLowerCase());
      }
    }
    return;
  }
  const rec = asRecord(v);
  if (rec) for (const [k, val] of Object.entries(rec)) if (val === true) into.add(k.toLowerCase());
}

export function parseModelCard(raw: unknown): ModelCard | undefined {
  const root = asRecord(raw);
  if (!root) return undefined;
  const supported = new Set<string>();
  const nested = [root, asRecord(root.capabilities), asRecord(root.limits), asRecord(root.architecture)];
  collectNames(root.supported_parameters, supported);
  collectNames(root.capabilities, supported);
  for (const n of nested) {
    if (!n) continue;
    collectNames(n.supported_parameters, supported);
    collectNames(n.parameters, supported);
    collectNames(n.supports, supported);
  }
  let contextLength: number | undefined;
  for (const n of nested) {
    contextLength ??= positiveInt(n?.context_length) ?? positiveInt(n?.max_context_length);
  }
  let maxOutputTokens: number | undefined;
  for (const n of nested) {
    maxOutputTokens ??= positiveInt(n?.default_max_output_tokens) ?? positiveInt(n?.max_output_tokens);
  }
  return { contextLength, maxOutputTokens, supported };
}

export async function fetchModelCard(get: (path: string) => Promise<unknown>, model: string) {
  try {
    return parseModelCard(await get(`/models/${encodeURIComponent(model)}`));
  } catch {
    return undefined;
  }
}

export function buildParams(card: ModelCard | undefined, desired: DesiredParams = {}): Record<string, unknown> {
  if (!card) return {};
  const has = (n: string) => card.supported.has(n);
  const out: Record<string, unknown> = {};
  if (desired.thinking !== undefined && has("thinking")) out.thinking = desired.thinking;
  if (desired.reasoningEffort !== undefined && has("reasoning_effort")) out.reasoning_effort = desired.reasoningEffort;
  if (desired.seed !== undefined && has("seed")) out.seed = desired.seed;
  if (desired.stop !== undefined && has("stop")) out.stop = desired.stop;
  if (desired.responseFormat !== undefined && has("response_format")) out.response_format = desired.responseFormat;
  if (desired.streamUsage && has("stream_options")) out.stream_options = { include_usage: true };
  return out;
}
