import type { MeResponse } from "../../shared/contracts";

export type Gate = "loading" | "landing" | "terms" | "banned" | "app";

export interface GateInput {
  authLoaded: boolean;
  isSignedIn: boolean;

  me: MeResponse | null;
}

export function pickGate(i: GateInput): Gate {
  if (!i.authLoaded) return "loading";
  if (!i.isSignedIn) return "landing";
  const me = i.me;
  if (!me) return "loading";
  if (me.needsSignIn) return "landing";
  if (me.user?.banned) return "banned";
  if (me.needsTerms) return "terms";
  return "app";
}
