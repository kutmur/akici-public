import type { ModerationResult, Moderator } from "../../core/ports/abuse";

export class FakeModerator implements Moderator {
  async check(text: string): Promise<ModerationResult> {
    if (text.includes("[[modfail]]")) return { status: "unavailable" };
    if (text.includes("[[flag]]")) return { status: "flagged", categories: ["fake"] };
    return { status: "passed" };
  }
}
