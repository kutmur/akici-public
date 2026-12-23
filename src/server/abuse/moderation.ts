import type { Moderator } from "../../core/ports/abuse";

export function createDisabledModerator(opts: { production: boolean }): Moderator {
  const status = opts.production ? "unavailable" : "passed";
  return { check: async () => ({ status }) };
}
