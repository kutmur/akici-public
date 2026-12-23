import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { CLOUDFLARE_IPV4, CLOUDFLARE_IPV6 } from "../../../src/server/http/cloudflare-ips";
import { createRangeMatcher, isCloudflareIp, parseIp } from "../../../src/server/http/ip-range";
import { clientIp } from "../../../src/server/http/util";

describe("parseIp", () => {
  it("parses v4, v6, compressed, embedded v4 and mapped addresses", () => {
    expect(parseIp("1.2.3.4")).toEqual({ version: 4, value: 0x01020304n });
    expect(parseIp("::ffff:1.2.3.4")).toEqual({ version: 4, value: 0x01020304n });
    expect(parseIp("::1")).toEqual({ version: 6, value: 1n });
    expect(parseIp("2606:4700::1")?.version).toBe(6);
    expect(parseIp("2606:4700:0:0:0:0:0:1")).toEqual(parseIp("2606:4700::1"));
    expect(parseIp("[2606:4700::1]")).toEqual(parseIp("2606:4700::1"));
  });

  it("rejects malformed input", () => {
    for (const bad of [
      "",
      "1.2.3",
      "1.2.3.256",
      "1.2.3.4.5",
      "::1::2",
      "gggg::1",
      "1:2:3:4:5:6:7:8:9",
      "abc",
      "1.2.3.4/24",
    ]) {
      expect(parseIp(bad)).toBeUndefined();
    }
  });
});

describe("createRangeMatcher", () => {
  const match = createRangeMatcher(["10.0.0.0/8", "192.168.1.128/25", "2001:db8::/32", "1.2.3.4/32"]);

  it("matches v4 prefixes at their boundaries", () => {
    expect(match("10.255.255.255")).toBe(true);
    expect(match("11.0.0.0")).toBe(false);
    expect(match("192.168.1.128")).toBe(true);
    expect(match("192.168.1.255")).toBe(true);
    expect(match("192.168.1.127")).toBe(false);
    expect(match("1.2.3.4")).toBe(true);
    expect(match("1.2.3.5")).toBe(false);
  });

  it("matches v6 prefixes and never crosses families", () => {
    expect(match("2001:db8:ffff::1")).toBe(true);
    expect(match("2001:db9::1")).toBe(false);
    expect(match("::ffff:10.1.2.3")).toBe(true);
    expect(match("not an ip")).toBe(false);
  });
});

describe("isCloudflareIp", () => {
  it("embeds the published lists", () => {
    expect(CLOUDFLARE_IPV4.length).toBeGreaterThanOrEqual(10);
    expect(CLOUDFLARE_IPV6.length).toBeGreaterThanOrEqual(5);
    expect(CLOUDFLARE_IPV4).toContain("173.245.48.0/20");
    expect(CLOUDFLARE_IPV6).toContain("2400:cb00::/32");
  });

  it("accepts Cloudflare edge addresses", () => {
    expect(isCloudflareIp("173.245.48.1")).toBe(true);
    expect(isCloudflareIp("104.16.0.1")).toBe(true);
    expect(isCloudflareIp("172.71.255.255")).toBe(true);
    expect(isCloudflareIp("2606:4700:4700::1111")).toBe(true);
    expect(isCloudflareIp("2c0f:f248::1")).toBe(true);
  });

  it("rejects other addresses", () => {
    expect(isCloudflareIp("8.8.8.8")).toBe(false);
    expect(isCloudflareIp("104.15.255.255")).toBe(false);
    expect(isCloudflareIp("203.0.113.7")).toBe(false);
    expect(isCloudflareIp("2001:4860:4860::8888")).toBe(false);
  });
});

describe("clientIp with CLOUDFLARE_ONLY", () => {
  const probe = (hops: number, cloudflareOnly: boolean) => {
    const app = new Hono();
    app.get("/", (c) => c.text(clientIp(c, true, hops, undefined, cloudflareOnly) ?? "none"));
    return async (xff: string, remote = "10.0.0.1"): Promise<string> =>
      (
        await app.request(
          "/",
          { headers: { "x-forwarded-for": xff } },
          { incoming: { socket: { remoteAddress: remote } } },
        )
      ).text();
  };
  const VISITOR = "203.0.113.9";
  const EDGE = "172.69.1.1";

  it("takes the visitor entry when the router peer is a Cloudflare edge", async () => {
    expect(await probe(2, true)(`${VISITOR}, ${EDGE}`)).toBe(VISITOR);
  });

  it("ignores a seeded XFF when the peer is not Cloudflare", async () => {
    const ip = probe(2, true);
    expect(await ip(`${VISITOR}, 198.51.100.5`)).toBe("198.51.100.5");
    expect(await ip(`${VISITOR}, ${EDGE}, 198.51.100.5`)).toBe("198.51.100.5");
    expect(await ip("198.51.100.5")).toBe("198.51.100.5");
  });

  it("a spoofed Cloudflare-looking entry that is not the rightmost does not help", async () => {
    expect(await probe(2, true)(`6.6.6.6, ${EDGE}, 198.51.100.5`)).toBe("198.51.100.5");
  });

  it("keeps the previous behaviour when the flag is off", async () => {
    expect(await probe(2, false)(`${VISITOR}, 198.51.100.5`)).toBe(VISITOR);
  });

  it("falls back to the socket when there is no header", async () => {
    expect(await probe(2, true)("", "10.9.9.9")).toBe("10.9.9.9");
  });
});

describe("ip-range edge cases", () => {
  it("rejects malformed IPv6 text", () => {
    expect(parseIp(":::")).toBeUndefined();
    expect(parseIp("1::2::3")).toBeUndefined();
    expect(isCloudflareIp(":::")).toBe(false);
    expect(isCloudflareIp("1::2::3")).toBe(false);
  });

  it("matches v4-mapped addresses against v4 ranges only, never v6 CIDRs", () => {
    const v6Only = createRangeMatcher(["2400:cb00::/32", "::ffff:0:0/96"]);
    expect(v6Only("::ffff:104.16.0.1")).toBe(false);
    expect(createRangeMatcher(["104.16.0.0/13"])("::ffff:104.16.0.1")).toBe(true);
    expect(createRangeMatcher(["2400:cb00::/32"])("2400:cb00::1")).toBe(true);
    expect(createRangeMatcher(["2400:cb00::/32"])("::ffff:36.0.0.1")).toBe(false);
  });

  it("ignores a zone suffix and accepts brackets", () => {
    expect(parseIp("fe80::1%eth0")).toEqual(parseIp("fe80::1"));
    expect(createRangeMatcher(["2400:cb00::/32"])("2400:cb00::1%eth0")).toBe(true);
    expect(parseIp("[2400:cb00::1]")).toEqual(parseIp("2400:cb00::1"));
    expect(parseIp("%eth0")).toBeUndefined();
    expect(parseIp("1.2.3.4%eth0")).toEqual(parseIp("1.2.3.4"));
  });
});
