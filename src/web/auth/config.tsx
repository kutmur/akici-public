import { createContext, useContext } from "react";
import type { PublicConfigResponse } from "../../shared/contracts";
import { getConfig } from "../api/client";

const Ctx = createContext<PublicConfigResponse | null>(null);
export const ConfigProvider = Ctx.Provider;

export function useConfig(): PublicConfigResponse {
  const v = useContext(Ctx);
  if (!v) throw new Error("ConfigProvider missing");
  return v;
}

function isConfig(v: unknown): v is PublicConfigResponse {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  const strOrNull = (x: unknown) => x === null || typeof x === "string";
  return (
    strOrNull(o.clerkPublishableKey) &&
    strOrNull(o.turnstileSiteKey) &&
    typeof o.fakeAuth === "boolean" &&
    typeof o.termsVersion === "string"
  );
}

export async function fetchConfig(): Promise<PublicConfigResponse | null> {
  try {
    const body: unknown = await getConfig();
    return isConfig(body) ? body : null;
  } catch {
    return null;
  }
}
