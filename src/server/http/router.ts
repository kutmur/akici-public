import { createApp, type AppDeps } from "./app";
import { toNodeHandler, type NodeHandler } from "./node";

export { toPublicJob, type PublicJob } from "./app";

export interface ApiDeps {
  getContainer: AppDeps["getContainer"];
  logger: AppDeps["logger"];

  pingIntervalMs?: number;
}

export function createApiHandler(deps: ApiDeps): NodeHandler {
  return toNodeHandler(
    createApp({
      getContainer: deps.getContainer,
      logger: deps.logger,
      sse: deps.pingIntervalMs === undefined ? undefined : { keepAliveMs: deps.pingIntervalMs },
    }),
  );
}
