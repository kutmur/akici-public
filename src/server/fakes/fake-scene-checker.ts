import type { SceneChecker } from "../pipeline/types";

export class FailingSceneChecker implements SceneChecker {
  async check(): Promise<string[]> {
    return ['Scene "yorunge" did not report ready (fake failure).'];
  }
}
