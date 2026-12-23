import { describe, expect, it, vi } from "vitest";
import { parseExplainer } from "../../src/markup/parse";

vi.mock("virtual:akici-toolkit", () => {
  throw new Error("chunk missing");
});

const { loadSceneToolkit } = await import("../../src/app/player-page");

const withScene = `<item anchor="intro" title="T" text="t"></item>
<say lang="en-US" title="T" text="[Hi](#intro)"/>
<item type="scene" anchor="s" title="S" text="s">
<item anchor="st1" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540"></div>
<script>const tl = gsap.timeline({paused:true}); tl.addLabel("st1"); window.__timelines["s"] = tl;</script>]]></item>
<say lang="en-US" title="S" text="[Scene](#s) [one](#st1)"/>`;

describe("loadSceneToolkit failure", () => {
  it("throws a clear error that keeps the import failure as its cause", async () => {
    const err = await loadSceneToolkit(parseExplainer(withScene)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("scene toolkit failed to load");
    expect((err as Error).cause).toBeInstanceOf(Error);
    const chain: string[] = [];
    for (let c: unknown = (err as Error).cause; c instanceof Error; c = c.cause) chain.push(c.message);
    expect(chain.join("\n")).toMatch(/chunk missing|error when mocking a module/);
  });
});
