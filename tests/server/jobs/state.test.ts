import { describe, expect, it } from "vitest";
import type { JobStatus } from "../../../src/core/ports";
import { assertTransition, canTransition, IllegalTransitionError, isTerminal } from "../../../src/server/jobs/state";

const ORDER: JobStatus[] = ["queued", "llm", "validating", "tts", "assembling", "verifying", "ready"];
const ALL: JobStatus[] = [...ORDER, "failed"];

describe("job state machine", () => {
  it("allows the straight line queued -> ready", () => {
    for (let i = 0; i < ORDER.length - 1; i++) expect(() => assertTransition(ORDER[i]!, ORDER[i + 1]!)).not.toThrow();
  });

  it("allows every non-terminal state to fail", () => {
    for (const s of ORDER.slice(0, -1)) expect(canTransition(s, "failed")).toBe(true);
  });

  it("never leaves ready or failed", () => {
    for (const from of ["ready", "failed"] as const) {
      expect(isTerminal(from)).toBe(true);
      for (const to of ALL) expect(() => assertTransition(from, to)).toThrow(IllegalTransitionError);
    }
  });

  it("allows queued -> tts (a job built from a cached explainer)", () => {
    expect(canTransition("queued", "tts")).toBe(true);
    expect(canTransition("queued", "verifying")).toBe(false);
  });

  it("rejects skipping, going back and staying put", () => {
    expect(() => assertTransition("queued", "assembling")).toThrow(/queued -> assembling/);
    expect(() => assertTransition("queued", "validating")).toThrow(IllegalTransitionError);
    expect(() => assertTransition("tts", "llm")).toThrow(IllegalTransitionError);
    expect(() => assertTransition("llm", "llm")).toThrow(IllegalTransitionError);
    expect(() => assertTransition("verifying", "queued")).toThrow(IllegalTransitionError);
    expect(() => assertTransition("llm", "ready")).toThrow(IllegalTransitionError);
  });
});
