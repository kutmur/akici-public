import OpenAI from "openai";
import { Agent } from "undici";

export interface EvrenSdkConfig {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  streamIdleTimeoutMs?: number;
}

const IDLE_MARGIN_MS = 30_000;

export function transportTimeouts(config: EvrenSdkConfig): { headersTimeout: number; bodyTimeout: number } | undefined {
  const idle = config.streamIdleTimeoutMs;
  if (idle === undefined) return undefined;
  return { headersTimeout: config.timeoutMs, bodyTimeout: idle > 0 ? idle + IDLE_MARGIN_MS : 0 };
}

export function createEvrenSdk(config: EvrenSdkConfig, fetchImpl?: typeof fetch): OpenAI {
  const timeouts = fetchImpl ? undefined : transportTimeouts(config);
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    maxRetries: 0,
    timeout: config.timeoutMs,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    ...(timeouts ? { fetchOptions: { dispatcher: new Agent(timeouts) } } : {}),
  });
}
