import { describe, expect, it } from "vitest";
import { failedJobKey } from "../../../src/web/features/composer/errors";
import { translate } from "../../../src/web/i18n";

describe("failedJobKey", () => {
  it("shows the daily capacity message for CAPACITY_EXHAUSTED", () => {
    expect(failedJobKey("CAPACITY_EXHAUSTED")).toBe("err.CAPACITY_EXHAUSTED");
    expect(translate("en", failedJobKey("CAPACITY_EXHAUSTED"))).toMatch(/tomorrow/);
  });
  it("shows a neutral service capacity message for SERVICE_CAPACITY_EXHAUSTED", () => {
    expect(failedJobKey("SERVICE_CAPACITY_EXHAUSTED")).toBe("err.CAPACITY_EXHAUSTED.service");
    expect(translate("tr", failedJobKey("SERVICE_CAPACITY_EXHAUSTED"))).toBe(
      "Servis kapasitesi şu an dolu, lütfen daha sonra tekrar dene.",
    );
    expect(translate("en", failedJobKey("SERVICE_CAPACITY_EXHAUSTED"))).not.toMatch(/tomorrow/);
  });
  it("keeps the interrupted and generic messages", () => {
    expect(failedJobKey("INTERRUPTED")).toBe("gen.interrupted");
    expect(failedJobKey("LLM_UNAVAILABLE")).toBe("gen.failed");
    expect(failedJobKey(undefined)).toBe("gen.failed");
  });
});
