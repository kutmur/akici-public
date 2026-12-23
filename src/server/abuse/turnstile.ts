import type { Logger } from "../../core/ports";
import type { TurnstileOutcome, TurnstileVerifier } from "../../core/ports/abuse";
import type { TurnstileAction } from "../../shared/turnstile";

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileDeps {
  secretKey: string;

  failOpen: boolean;

  hostnames: readonly string[];
  fetch?: typeof fetch;

  timeoutMs?: number;
  logger: Logger;
}

export interface ConfiguredTurnstileVerifier extends TurnstileVerifier {
  readonly failOpen: boolean;
}

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1"] as const;
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set([...LOCAL_HOSTNAMES, "::1", "[::1]"]);

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

export function turnstileHostnames(
  publicBaseUrl: string | undefined,
  production: boolean,
  allowedOrigins: readonly string[] = [],
): string[] {
  const out = new Set<string>();
  for (const url of [publicBaseUrl, ...allowedOrigins]) {
    const host = hostOf(url);
    if (host && !(production && LOOPBACK_HOSTNAMES.has(host))) out.add(host);
  }
  if (!production) for (const h of LOCAL_HOSTNAMES) out.add(h);
  return [...out];
}

function field(json: object, key: string): unknown {
  return key in json ? (json as Record<string, unknown>)[key] : undefined;
}

export function createTurnstileVerifier(deps: TurnstileDeps): ConfiguredTurnstileVerifier {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 3000;
  const hostnames = new Set(deps.hostnames.map((h) => h.toLowerCase()));
  const accepted = (json: object, action: TurnstileAction): boolean => {
    const hostname = field(json, "hostname");
    if (typeof hostname !== "string" || !hostnames.has(hostname.toLowerCase())) {
      deps.logger.warn("turnstile.hostname_mismatch", {});
      return false;
    }
    if (field(json, "action") !== action) {
      deps.logger.warn("turnstile.action_mismatch", { expected: action });
      return false;
    }
    return true;
  };
  return {
    failOpen: deps.failOpen,
    async verify(token, ip, action): Promise<TurnstileOutcome> {
      if (token === undefined || token.trim() === "") return "invalid";
      const body = new URLSearchParams({ secret: deps.secretKey, response: token });
      if (ip) body.set("remoteip", ip);
      try {
        const res = await doFetch(TURNSTILE_VERIFY_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status >= 500) {
          deps.logger.warn("turnstile.unavailable", { status: res.status });
          return "unavailable";
        }
        const json: unknown = await res.json().catch(() => undefined);
        if (typeof json === "object" && json !== null && "success" in json) {
          return field(json, "success") === true && accepted(json, action) ? "ok" : "invalid";
        }
        deps.logger.warn("turnstile.unparseable", { status: res.status });
        return res.ok ? "unavailable" : "invalid";
      } catch (err) {
        deps.logger.warn("turnstile.unavailable", { reason: err instanceof Error ? err.name : "error" });
        return "unavailable";
      }
    },
  };
}
