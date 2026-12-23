import * as Sentry from "@sentry/node";

export function captureServerError(error: unknown, tags: Readonly<Record<string, string>> = {}): void {
  Sentry.withScope((scope) => {
    for (const [k, v] of Object.entries(tags)) scope.setTag(k, v);
    Sentry.captureException(error);
  });
}

export async function flushObservability(timeoutMs: number): Promise<void> {
  await Sentry.close(timeoutMs).catch(() => false);
}
