import { describe, expect, it } from "vitest";
import { collectExplainerText, moderationText } from "../../../src/server/moderation/content";

const XML = `<item anchor="intro" title="Giris" text="Madde metni"></item>
<say lang="en-US" title="T" text="[Selam dunya](#intro) anlatim satiri."/>
<followup prompt="Devam sorusu bir"/><followup prompt="Devam sorusu iki"/>`;

describe("collectExplainerText", () => {
  it("collects job title, explainer title, item text and say lines", () => {
    const c = collectExplainerText(XML, "Is Basligi");
    const all = c.visible.join("\n");
    for (const needle of ["Is Basligi", "Giris", "Madde metni", "Selam dunya anlatim satiri.", "Devam sorusu bir"]) {
      expect(all).toContain(needle);
    }
  });

  it("includes visible scene text and keeps long script literals as hidden text", () => {
    const xml = `<item type="scene" anchor="s" title="Sahne" text="t">
<item anchor="st1" title="bir"/>
<![CDATA[<div data-composition-id="s" data-width="960" data-height="540"><h1>Gorunen yazi</h1><p aria-label="etiket metni">x</p></div>
<script>const m = "gizli uzun metin burada"; window.__timelines["s"] = gsap.timeline({paused:true});</script>]]></item>
<say lang="en-US" title="T" text="[Hi](#s) [one](#st1)"/>
<followup prompt="1"/><followup prompt="2"/>`;
    const c = collectExplainerText(xml);
    expect(c.visible.join("\n")).toContain("Gorunen yazi");
    expect(c.visible.join("\n")).toContain("etiket metni");
    expect(c.hidden).toContain("gizli uzun metin burada");
    expect(moderationText(c)).toContain("gizli uzun metin burada");
  });
});
