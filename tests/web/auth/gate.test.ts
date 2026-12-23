import { describe, expect, it } from "vitest";
import type { MeResponse } from "../../../src/shared/contracts";
import { pickGate } from "../../../src/web/auth/gate";

function me(over: Partial<MeResponse> = {}, user: Partial<NonNullable<MeResponse["user"]>> = {}): MeResponse {
  return {
    user: { id: "u", email: null, role: "user", termsAccepted: true, banned: false, ...user },
    needsSignIn: false,
    needsTerms: false,
    quota: { balance: 3, daily: 3, resetsAt: "2026-01-01T00:00:00Z" },
    capacityLeft: true,
    llm: { models: [], defaultModel: null, geminiAvailable: false },
    termsVersion: "1",
    ...over,
  };
}

describe("pickGate", () => {
  it("waits for auth to load", () => {
    expect(pickGate({ authLoaded: false, isSignedIn: false, me: null })).toBe("loading");
  });
  it("shows the landing when signed out, ignoring stale me", () => {
    expect(pickGate({ authLoaded: true, isSignedIn: false, me: null })).toBe("landing");
    expect(pickGate({ authLoaded: true, isSignedIn: false, me: me() })).toBe("landing");
  });
  it("waits for /api/me when signed in", () => {
    expect(pickGate({ authLoaded: true, isSignedIn: true, me: null })).toBe("loading");
  });
  it("falls back to landing when the server says sign in", () => {
    expect(pickGate({ authLoaded: true, isSignedIn: true, me: me({ needsSignIn: true, user: null }) })).toBe("landing");
  });
  it("orders banned, terms, app", () => {
    const base = { authLoaded: true, isSignedIn: true };
    expect(pickGate({ ...base, me: me({ needsTerms: true }, { banned: true }) })).toBe("banned");
    expect(pickGate({ ...base, me: me({ needsTerms: true }) })).toBe("terms");
    expect(pickGate({ ...base, me: me() })).toBe("app");
  });
});
