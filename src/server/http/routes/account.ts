import { Hono, type MiddlewareHandler } from "hono";
import type { Logger } from "../../../core/ports";
import type { QuotaService } from "../../../core/ports/quota";
import type { UserStore } from "../../../core/ports/users";
import { type LlmModelsInfo, type MeResponse, type PublicConfigResponse } from "../../../shared/contracts";
import type { PublicObservability } from "../../observability/settings";
import type { AbuseConfig, AuthConfig } from "../../config";
import type { AppEnv } from "../env";
import { HttpError, errorResponse, jsonResponse, readBody } from "../util";

export interface AccountRoutesDeps {
  users: UserStore;
  quota: QuotaService;
  spendRemaining: () => Promise<{ usd: number; cr: number | null }>;

  llmInfo: () => Promise<LlmModelsInfo>;
  fallbackAvailable: boolean;
  reserveUsd: number;
  auth: AuthConfig;
  abuse: Pick<AbuseConfig, "turnstileSiteKey"> & Partial<Pick<AbuseConfig, "turnstileDisabled">>;
  logger: Logger;
  requireUser: MiddlewareHandler<AppEnv>;

  publicConfig?: PublicObservability;
}

export async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  const text = await readBody(req);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new HttpError(400, "INVALID_INPUT", "Request body must be valid JSON.");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new HttpError(400, "INVALID_INPUT", "Request body must be a JSON object.");
  }
  return Object.fromEntries(Object.entries(raw));
}

export function createAccountRoutes(deps: AccountRoutesDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { users, quota } = deps;

  async function capacityLeft(): Promise<boolean> {
    const rem = await deps.spendRemaining();
    const usdOk = deps.fallbackAvailable || rem.usd >= deps.reserveUsd;
    return usdOk && (rem.cr === null || rem.cr > 0);
  }

  app.get("/api/config", () => {
    const body: PublicConfigResponse = {
      clerkPublishableKey: deps.auth.fake ? null : (deps.auth.clerkPublishableKey ?? null),
      turnstileSiteKey: deps.auth.fake || deps.abuse.turnstileDisabled ? null : (deps.abuse.turnstileSiteKey ?? null),
      fakeAuth: deps.auth.fake,
      termsVersion: deps.auth.termsVersion,
      sentry: deps.publicConfig?.sentry ?? null,
      analytics: deps.publicConfig?.analytics ?? false,
    };
    return jsonResponse(200, body);
  });

  app.get("/api/me", async (c) => {
    const user = c.var.user;
    const capacity = await capacityLeft();
    const base = {
      termsVersion: deps.auth.termsVersion,
      capacityLeft: capacity,
      llm: await deps.llmInfo(),
    };
    if (!user) {
      const body: MeResponse = {
        user: null,
        needsSignIn: true,
        needsTerms: false,
        quota: null,
        ...base,
      };
      return jsonResponse(200, body);
    }
    const system = await quota.remaining({ ownerId: user.id, kind: "system" });
    const body: MeResponse = {
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        termsAccepted: user.acceptedTermsVersion === deps.auth.termsVersion,
        banned: user.bannedAt !== null,
      },
      needsSignIn: false,
      needsTerms: user.acceptedTermsVersion !== deps.auth.termsVersion,
      quota: {
        balance: system.balance,
        daily: system.daily,
        resetsAt: system.resetsAt,
      },
      ...base,
    };
    return jsonResponse(200, body);
  });

  app.post("/api/terms/accept", deps.requireUser, async (c) => {
    const user = c.var.user;
    if (!user) return errorResponse(401, "UNAUTHENTICATED", "Sign in first.");
    const body = await readJsonObject(c.req.raw);
    if (body.version !== deps.auth.termsVersion) {
      return errorResponse(400, "INVALID_INPUT", "The terms version is not current.");
    }
    if (body.termsAccepted !== true || body.crossBorderConsent !== true || body.adult !== true) {
      return errorResponse(400, "CONSENT_REQUIRED", "All three confirmations are required to continue.");
    }
    await users.acceptTerms(user.id, deps.auth.termsVersion);
    return jsonResponse(200, { ok: true });
  });

  return app;
}
