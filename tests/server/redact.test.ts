import { afterEach, describe, expect, it } from "vitest";
import { redact, redactDeep, registerSecret } from "../../src/server/redact";

const SECRET = "zz/Sentinel+Key=value&9";
const unregs: Array<() => void> = [];
afterEach(() => {
  while (unregs.length) unregs.pop()?.();
});

describe("redact", () => {
  it("scrubs a registered secret in plain, URL-encoded, base64 and JSON forms", () => {
    unregs.push(registerSecret(SECRET));
    const b64 = Buffer.from(SECRET).toString("base64");
    const text = [
      `plain ${SECRET}`,
      `url ${encodeURIComponent(SECRET)}`,
      `b64 ${b64}`,
      `json ${JSON.stringify({ note: SECRET })}`,
    ].join("\n");
    const out = redact(text);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(encodeURIComponent(SECRET));
    expect(out).not.toContain(b64);
    expect(out).toContain("[redacted]");
  });
  it("stops scrubbing after unregister", () => {
    const off = registerSecret("plainsecretvalue");
    expect(redact("a plainsecretvalue b")).toBe("a [redacted] b");
    off();
    off();
    expect(redact("a plainsecretvalue b")).toBe("a plainsecretvalue b");
  });
  it("keeps a secret registered twice until both are released", () => {
    const a = registerSecret("dupsecretvalue");
    const b = registerSecret("dupsecretvalue");
    a();
    expect(redact("dupsecretvalue")).toBe("[redacted]");
    b();
    expect(redact("dupsecretvalue")).toBe("dupsecretvalue");
  });
  it("scrubs Google keys, sk- keys, bearer tokens and assignments", () => {
    const g = "AIza" + "a".repeat(35);
    expect(redact(`x ${g} y`)).toBe("x [redacted] y");
    expect(redact("k sk-abcdefghijklmnopqrstu")).toBe("k [redacted]");
    expect(redact("Authorization: Bearer abc.def")).not.toContain("abc.def");
    expect(redact("?key=hunter2&a=1")).toBe("?key=[redacted]&a=1");
    expect(redact('{"api_key": "hunter2"}')).not.toContain("hunter2");
  });
  it("leaves normal Turkish text alone", () => {
    const t = "Fotosentez, bitkilerin ışıktan enerji üretmesidir. Işık, su ve karbondioksit gerekir.";
    expect(redact(t)).toBe(t);
  });
});

describe("redactDeep", () => {
  it("redacts secret keys and strings but keeps numbers like inputTok", () => {
    unregs.push(registerSecret("deepsecretvalue"));
    const out = redactDeep({
      apiKey: "x",
      inputTok: 12,
      nested: [{ msg: "has deepsecretvalue inside", password: 1 }],
    });
    expect(out).toEqual({
      apiKey: "[redacted]",
      inputTok: 12,
      nested: [{ msg: "has [redacted] inside", password: "[redacted]" }],
    });
  });
  it("survives cycles", () => {
    const o: Record<string, unknown> = { a: 1 };
    o.self = o;
    expect(redactDeep(o)).toEqual({ a: 1, self: "[circular]" });
  });
});
