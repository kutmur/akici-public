import { afterEach, describe, expect, it } from "vitest";
import type { LogFields, Logger } from "../../../src/core/ports";
import { createContainer } from "../../../src/server/container";
import { redact } from "../../../src/server/redact";
import { createTestDb } from "../../../src/server/db/testing";
import { closingWith, sandbox, type Sandbox } from "./helpers";

const GEMINI = "zz-GEMINI-SENTINEL-0123456789abcdef";
const EVREN = "zz-EVREN-SENTINEL-0123456789abcdefg";
const AZURE = "zz-AZURE-SENTINEL-0123456789abcdefg";

interface Line {
  level: string;
  msg: string;
  fields?: LogFields;
}
function memLogger(): { logger: Logger; lines: Line[] } {
  const lines: Line[] = [];
  const mk = (level: string) => (msg: string, fields?: LogFields) => void lines.push({ level, msg, fields });
  const logger: Logger = { info: mk("info"), warn: mk("warn"), error: mk("error"), child: () => logger };
  return { logger, lines };
}

let sb: Sandbox | undefined;
afterEach(async () => {
  await sb?.cleanup();
  sb = undefined;
});

const build = async (env: Record<string, string>) => {
  sb = sandbox();
  const log = memLogger();
  const db = await createTestDb();
  const c = await createContainer(
    { PGLITE_MEMORY: "1", DATA_DIR: sb.dir, CLERK_SECRET_KEY: "zz-clerk-secret", ...env },
    { logger: log.logger, outDir: sb.outDir, voiceDir: sb.voiceDir, db },
  );
  sb.containers.push(closingWith(c, db));
  return { c, ...log };
};

describe("createContainer on Heroku", () => {
  it("refuses FAKE_VENDORS=1 and a missing TRUST_PROXY", async () => {
    sb = sandbox();
    const base = { PGLITE_MEMORY: "1", DATA_DIR: sb.dir };
    await expect(createContainer({ ...base, DYNO: "web.1", TRUST_PROXY: "1", FAKE_VENDORS: "1" })).rejects.toThrow(
      /FAKE_VENDORS/,
    );
    await expect(
      createContainer({ ...base, HEROKU_APP_NAME: "x", TRUST_PROXY: "1", FAKE_VENDORS: "1" }),
    ).rejects.toThrow(/FAKE_VENDORS/);
    await expect(createContainer({ ...base, DYNO: "web.1" })).rejects.toThrow(/TRUST_PROXY/);
  });
});

describe("createContainer in real mode", () => {
  it("logs pricing.missing for a Gemini model without a price entry", async () => {
    const { lines } = await build({ GEMINI_API_KEY: GEMINI, EVREN_API_KEY: EVREN, GEMINI_MODEL: "gemini-unpriced-9" });
    expect(lines.filter((l) => l.msg === "pricing.missing")).toContainEqual({
      level: "warn",
      msg: "pricing.missing",
      fields: { provider: "gemini", model: "gemini-unpriced-9" },
    });
  });

  it("does not warn for a priced Gemini model", async () => {
    const { lines } = await build({
      GEMINI_API_KEY: GEMINI,
      EVREN_API_KEY: EVREN,
      GEMINI_MODEL: "gemini-2.5-flash-lite",
    });
    expect(lines.filter((l) => l.msg === "pricing.missing" && l.fields?.provider === "gemini")).toEqual([]);
  });

  it("ignores EVREN_MODEL with a startup warning and keeps the default chain", async () => {
    const { lines } = await build({ GEMINI_API_KEY: GEMINI, EVREN_API_KEY: EVREN, EVREN_MODEL: "deepseek-v4.1-flash" });
    expect(lines.some((l) => l.level === "warn" && l.msg === "config.evren_model_ignored")).toBe(true);
    expect(lines.find((l) => l.msg === "llm.chain")?.fields).toEqual({
      evren: "qwen3.8-flash-next,deepseek-v4.1-flash,glm-5.3,gemma-4-31b",
    });
  });

  it("uses the clef decision router when EVREN is configured and the off router when switched off", async () => {
    const on = await build({ GEMINI_API_KEY: GEMINI, EVREN_API_KEY: EVREN });
    expect(on.lines.find((l) => l.msg === "intent.mode")?.fields).toEqual({ mode: "evren", model: "clef" });
    await sb?.cleanup();
    const off = await build({ GEMINI_API_KEY: GEMINI, EVREN_API_KEY: EVREN, INTENT_ROUTER: "off" });
    expect(off.lines.find((l) => l.msg === "intent.mode")?.fields).toEqual({ mode: "off (INTENT_ROUTER=off)" });
    expect(await off.c.intent.decide("x")).toMatchObject({ mode: "educational", fallback: "off" });
  });

  it("marks the system LLM configured when a Gemini key is set", async () => {
    expect((await build({ GEMINI_API_KEY: GEMINI, EVREN_API_KEY: EVREN })).c.systemLlmConfigured).toBe(true);
  });

  it("registers the system secrets so the redactor masks them", async () => {
    await build({ GEMINI_API_KEY: GEMINI, EVREN_API_KEY: EVREN, AZURE_TTS_KEY: AZURE, AZURE_TTS_REGION: "westeurope" });
    for (const secret of [GEMINI, EVREN, AZURE]) {
      expect(redact(`prefix ${secret} suffix`)).toBe("prefix [redacted] suffix");
    }
  });
});
