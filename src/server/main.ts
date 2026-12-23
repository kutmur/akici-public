import { join } from "node:path";
import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { createLogger } from "./adapters/log";
import { createContainer } from "./container";
import { loadDotenvFiles } from "./env";
import { createApp } from "./http/app";
import { createVoiceStaticHandler } from "./http/voice-static";
import { captureServerError, flushObservability } from "./observability/capture";
import { redact } from "./redact";
import { assertProductionConfig, assertProductionWhenHosted, buildServerPlan, openContainer } from "./startup";

if (process.env.NODE_ENV !== "production") loadDotenvFiles();

const SHUTDOWN_FORCE_MS = 28_000;

const FLUSH_TIMEOUT_MS = 2_000;

const DRAIN_TIMEOUT_MS = 15_000;

const DEV_DRAIN_TIMEOUT_MS = 5_000;

const errorText = (e: unknown): string => redact(e instanceof Error ? e.message : String(e)).slice(0, 500);

async function main(): Promise<void> {
  const logger = createLogger();

  let stop: ((signal: string, exitCode: number) => void) | undefined; // eslint-disable-line prefer-const
  process.on("unhandledRejection", (reason: unknown) => {
    logger.error("process.unhandled_rejection", { error: errorText(reason) });
    captureServerError(reason, { source: "unhandledRejection" });
  });
  process.on("uncaughtException", (e: Error) => {
    logger.error("process.uncaught_exception", { error: errorText(e) });
    captureServerError(e, { source: "uncaughtException" });
    if (stop) stop("uncaughtException", 1);
    else void flushObservability(FLUSH_TIMEOUT_MS).finally(() => process.exit(1));
  });
  assertProductionWhenHosted(process.env);
  assertProductionConfig(process.env, (message) => logger.warn("config.warning", { message }));
  const plan = buildServerPlan(process.env);
  const { production, fakeVendors, dataDir } = plan;
  const voiceDir = join(dataDir, "work", "voice");

  const container = await openContainer(
    () => createContainer(process.env, { logger, voiceDir, baseUrl: plan.options.publicBaseUrl }),
    !production,
  );
  await container.recover();
  container.sweeper.start();

  if (production && !plan.staticPresent) {
    logger.warn("static.missing", { dir: plan.staticDir });
  }
  const app = createApp({ ...plan.options, getContainer: () => container, logger });

  const listener = getRequestListener(app.fetch);
  const voiceHandler = fakeVendors && !production ? createVoiceStaticHandler(voiceDir) : undefined;
  const httpServer = createServer((req, res) => {
    if (voiceHandler) voiceHandler(req, res, () => void listener(req, res));
    else void listener(req, res);
  });
  httpServer.listen(plan.port, () => {
    logger.info("server.listening", { url: `http://localhost:${plan.port}` });
  });

  let stopping = false;
  const shutdown = (signal: string, exitCode = 0): void => {
    if (stopping) return;
    stopping = true;
    logger.info("server.shutdown", { signal });
    const force = setTimeout(() => process.exit(1), SHUTDOWN_FORCE_MS);
    force.unref();

    container.orchestrator.close();
    httpServer.close(() => {
      container
        .close({ drainTimeoutMs: production ? DRAIN_TIMEOUT_MS : DEV_DRAIN_TIMEOUT_MS })
        .then(async ({ drained }) => {
          logger.info("server.stopped", { drained });
          await flushObservability(FLUSH_TIMEOUT_MS);
          process.exit(exitCode);
        })
        .catch(async (e: unknown) => {
          logger.error("server.stop_failed", { error: errorText(e) });
          captureServerError(e, { source: "shutdown" });
          await flushObservability(FLUSH_TIMEOUT_MS);
          process.exit(1);
        });
    });
    if ("closeIdleConnections" in httpServer) httpServer.closeIdleConnections();

    const sweep = setTimeout(() => {
      if ("closeAllConnections" in httpServer) httpServer.closeAllConnections();
    }, 2_000);
    sweep.unref();
  };
  stop = shutdown;
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((e: unknown) => {
  console.error("Fatal startup error:", errorText(e));
  process.exit(1);
});
