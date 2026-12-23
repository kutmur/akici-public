export type LlmDetail =
  { phase: "waiting" } | { phase: "reasoning"; chars: number } | { phase: "writing"; chars: number };

export function formatLlmDetail(d: LlmDetail): string {
  return d.phase === "waiting" ? "waiting" : `${d.phase}:${Math.max(0, Math.floor(d.chars))}`;
}
