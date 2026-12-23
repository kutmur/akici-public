export type Stage = "script" | "voice" | "assemble" | "verify";
export const STAGES: readonly Stage[] = ["script", "voice", "assemble", "verify"];

export function stageOf(status: string): Stage {
  switch (status) {
    case "tts":
      return "voice";
    case "assembling":
      return "assemble";
    case "verifying":
    case "ready":
      return "verify";
    default:
      return "script";
  }
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}
