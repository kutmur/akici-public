import { afterEach, describe, expect, it } from "vitest";
import type { MeResponse } from "../../../src/shared/contracts";
import { costOf, PROMPT, startHarness, traceLines, type Harness } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const me = async (hh: Harness) => (JSON.parse((await hh.get("/api/me")).text) as MeResponse).llm;

describe("model picker", () => {
  it("lists Gemini plus every EVREN chain model and defaults to Gemini", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" });
    const llm = await me(h);
    expect(llm.geminiAvailable).toBe(true);
    expect(llm.defaultModel).toBe("gemini-3.6-flash");
    expect(llm.models.map((m) => [m.id, m.speed, m.etaSeconds])).toEqual([
      ["gemini-3.6-flash", "fast", [20, 20]],
      ["qwen3.8-flash-next", "medium", [120, 120]],
      ["deepseek-v4.1-flash", "slow", [300, 420]],
      ["glm-5.3", "slow", [300, 420]],
      ["gemma-4-31b", "medium", [120, 240]],
    ]);
    expect(llm.models.map((m) => [m.id, m.label, m.available])).toEqual([
      ["gemini-3.6-flash", "Gemini 3.6 Flash", true],
      ["qwen3.8-flash-next", "Qwen 3.8 Flash", true],
      ["deepseek-v4.1-flash", "DeepSeek v4.1 Flash", true],
      ["glm-5.3", "GLM 5.3", true],
      ["gemma-4-31b", "Gemma 4 31B", true],
    ]);
  });

  it("follows EVREN_MODELS", async () => {
    h = await startHarness({ EVREN_MODELS: "glm-5.3,custom-x" });
    const llm = await me(h);
    expect(llm.models.map((m) => m.id)).toEqual(["gemini-3.6-flash", "glm-5.3", "custom-x"]);
    expect(llm.models.at(-1)?.label).toBe("custom-x");
  });

  it("disables Gemini and defaults to the first EVREN model when the cap is reached", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "0" });
    const llm = await me(h);
    expect(llm.geminiAvailable).toBe(false);
    expect(llm.models[0]).toMatchObject({ id: "gemini-3.6-flash", provider: "gemini", available: false });
    expect(llm.defaultModel).toBe("qwen3.8-flash-next");
  });

  it("rejects an unknown model with 400 INVALID_MODEL and creates nothing", async () => {
    h = await startHarness();
    const res = await h.post({ ...PROMPT, model: "gpt-9" });
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe("INVALID_MODEL");
    expect(h.c.repository.list()).toHaveLength(0);
  });

  it("tries the selected EVREN model first and records requested and actual model", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" });
    const res = await h.post({ ...PROMPT, model: "glm-5.3" });
    expect(res.status).toBe(202);
    const job = await h.finish(res.json.job!.id);
    const cost = costOf(h, job.id);
    expect(cost.attempts[0]?.provider).toBe("evren");
    expect(cost.requestedModel).toBe("glm-5.3");
    expect(cost.llmProvider).toBe("evren");
    const submitted = traceLines(h, job.id).find((l) => l.msg === "job.submitted" || l.event === "job.submitted");
    expect(JSON.stringify(submitted)).toContain("glm-5.3");
  });

  it("tries Gemini first when it is selected and not capped", async () => {
    h = await startHarness({ SPEND_CAP_USD_DAILY: "1" });
    const res = await h.post({ ...PROMPT, model: "gemini-3.6-flash" });
    const job = await h.finish(res.json.job!.id);
    const cost = costOf(h, job.id);
    expect(cost.attempts[0]?.provider).toBe("gemini");
    expect(cost.requestedModel).toBe("gemini-3.6-flash");
  });

  it("refuses an explicit Gemini pick while Gemini is capped instead of silently using EVREN", async () => {
    const hh = await startHarness({ SPEND_CAP_USD_DAILY: "0" });
    h = hh;
    const me = async () => JSON.parse((await hh.get("/api/me")).text) as MeResponse;
    const before = (await me()).quota?.balance;
    const res = await hh.post({ ...PROMPT, model: "gemini-3.6-flash" });
    expect(res.status).toBe(409);
    expect((res.json.error as { code?: string } | undefined)?.code).toBe("GEMINI_CAPACITY_REACHED");
    expect(hh.c.repository.list()).toHaveLength(0);
    expect((await me()).quota?.balance).toBe(before);
  });
});
