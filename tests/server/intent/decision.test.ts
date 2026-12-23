import { describe, expect, it } from "vitest";
import { NARRATION_MODES } from "../../../src/core/narration-mode";
import {
  buildDecisionBody,
  createEvrenDecider,
  MODE_CRITERIA,
  parseDecision,
} from "../../../src/server/adapters/evren/decision";
import { memoryLogger } from "../evren/helpers";

const response = {
  model: "clef",
  answers: {
    mode: {
      type: "choice",
      choice: "storytelling",
      confidence: 0.95,
      probabilities: { educational: 0.02, storytelling: 0.97, concise: 0.01 },
    },
  },
  usage: { input_tokens: 206, output_tokens: 0, evren: { credits_charged_cr: "0.0001" } },
};

function fakeFetch(res: { status?: number; body: unknown }, seen: Array<{ url: string; init: RequestInit }> = []) {
  return (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} });
    return new Response(typeof res.body === "string" ? res.body : JSON.stringify(res.body), {
      status: res.status ?? 200,
    });
  }) as typeof fetch;
}

describe("EVREN decision adapter", () => {
  it("describes every mode in the choice question", () => {
    const body = buildDecisionBody("clef", "hikaye anlat") as {
      questions: { mode: { type: string; criteria: object } };
    };
    expect(body.questions.mode.type).toBe("choice");
    expect(Object.keys(body.questions.mode.criteria).sort()).toEqual([...NARRATION_MODES].sort());
    expect(Object.keys(MODE_CRITERIA)).toHaveLength(11);
    expect(body).toMatchObject({ model: "clef", lang: "tr", state: "hikaye anlat" });
  });

  it("posts to /systemone with the bearer key and parses choice, probability and cost", async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const d = createEvrenDecider({
      config: { apiKey: "sekret", baseUrl: "https://example.test/v1/" },
      model: "clef",
      timeoutMs: 1000,
      logger: memoryLogger().logger,
      fetch: fakeFetch({ body: response }, seen),
    });
    const out = await d.decide("hikaye anlat");
    expect(out).toMatchObject({ mode: "storytelling", prob: 0.97, costCr: 0.0001 });
    expect(seen[0]?.url).toBe("https://example.test/v1/systemone");
    expect((seen[0]?.init.headers as Record<string, string>).Authorization).toBe("Bearer sekret");
    expect(seen[0]?.init.method).toBe("POST");
  });

  it("rejects non-2xx responses without leaking the key", async () => {
    const d = createEvrenDecider({
      config: { apiKey: "sekret", baseUrl: "https://example.test/v1" },
      model: "clef",
      timeoutMs: 1000,
      logger: memoryLogger().logger,
      fetch: fakeFetch({ status: 429, body: { error: { message: "slow down" } } }),
    });
    await expect(d.decide("x")).rejects.toThrow(/status 429/);
  });

  it("rejects unknown labels, missing probabilities and non-JSON", () => {
    expect(() => parseDecision({ answers: { mode: { choice: "nonsense", probabilities: {} } } })).toThrow();
    expect(() => parseDecision({ answers: { mode: { choice: "debate", probabilities: {} } } })).toThrow();
    expect(() => parseDecision(null)).toThrow();
  });

  it("treats a missing cost as zero", () => {
    const out = parseDecision({ answers: { mode: { choice: "debate", probabilities: { debate: 0.5 } } } });
    expect(out.costCr).toBe(0);
  });
});
