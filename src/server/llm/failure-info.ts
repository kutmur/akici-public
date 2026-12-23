export interface LlmFailureInfo {
  httpStatus?: number;
  providerStatus?: string;
  retryAfterMs?: number;
  detail?: string;
}

const registry = new WeakMap<object, LlmFailureInfo>();

export function attachFailureInfo<T extends object>(error: T, info: LlmFailureInfo): T {
  registry.set(error, info);
  return error;
}

export function failureInfoOf(error: unknown): LlmFailureInfo | undefined {
  return typeof error === "object" && error !== null ? registry.get(error) : undefined;
}
