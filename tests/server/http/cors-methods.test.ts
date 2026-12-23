import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { corsMiddleware, CORS_ALLOW_METHODS } from "../../../src/server/http/cors";

const clientSource = readFileSync("src/web/api/client.ts", "utf8");

const usedVerbs = [...clientSource.matchAll(/\brequest(?:Text)?(?:<[^>]*>)?\(\s*"([A-Z]+)"/g)].map((m) => m[1] ?? "");

describe("CORS allowed methods", () => {
  it("finds the verbs the client uses", () => {
    expect(new Set(usedVerbs)).toEqual(new Set(["GET", "POST", "PUT", "DELETE"]));
  });

  it.each([...new Set(usedVerbs)])("allows %s in the list and in the preflight response", async (verb) => {
    expect(CORS_ALLOW_METHODS).toContain(verb);
    const app = new Hono();
    app.use("*", corsMiddleware(new Set(["https://app.example.com"])));
    const res = await app.request("/api/x", {
      method: "OPTIONS",
      headers: { origin: "https://app.example.com", "access-control-request-method": verb },
    });
    const allowed = (res.headers.get("access-control-allow-methods") ?? "").split(/,\s*/);
    expect(allowed).toContain(verb);
  });
});
