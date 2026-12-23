import type { TtsClient } from "../../core/ports";
import type { Semaphore } from "../../core/semaphore";

export function createLimitedTtsClient(client: TtsClient, sem: Semaphore): TtsClient {
  return {
    name: client.name,
    synthesize: (req, signal) => sem.run(() => client.synthesize(req, signal), signal),
  };
}
