import { describe, expect, it, vi } from "vitest";
import { parseExplainer } from "../../src/markup/parse";

const loads = vi.hoisted(() => ({ count: 0 }));

vi.mock("virtual:akici-toolkit", () => {
  loads.count++;
  return { default: "/* toolkit */" };
});

const { loadSceneToolkit } = await import("../../src/app/player-page");

const plain = `<item anchor="intro" title="T" text="t"></item>
<say lang="en-US" title="T" text="[Hi](#intro)"/>`;

const withScene = `${plain}
<item type="scene" anchor="s" title="S" text="s">
<item anchor="st1" title="one"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540"></div>
<script>const tl = gsap.timeline({paused:true}); tl.addLabel("st1"); window.__timelines["s"] = tl;</script>]]></item>
<say lang="en-US" title="S" text="[Scene](#s) [one](#st1)"/>`;

describe("loadSceneToolkit", () => {
  it("does not load the toolkit for an explainer without scene slides", async () => {
    expect(await loadSceneToolkit(parseExplainer(plain))).toBe("");
    expect(loads.count).toBe(0);
  });

  it("loads the toolkit lazily once a scene slide is present", async () => {
    expect(await loadSceneToolkit(parseExplainer(withScene))).toBe("/* toolkit */");
    expect(loads.count).toBe(1);
  });
});
