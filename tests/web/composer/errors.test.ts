import { describe, expect, it } from "vitest";
import { noticeForCode } from "../../../src/web/features/composer/errors";

describe("composer notices for a busy service", () => {
  it("shows the busy message for SERVICE_BUSY and QUEUE_FULL", () => {
    expect(noticeForCode("SERVICE_BUSY")).toEqual({ key: "err.QUEUE_FULL", needsSignIn: false });
    expect(noticeForCode("QUEUE_FULL")).toEqual({ key: "err.QUEUE_FULL", needsSignIn: false });
  });
});
