import { parseNarration } from "./narration";

export function spokenText(sayText: string): string {
  return parseNarration(sayText).words.join(" ");
}
