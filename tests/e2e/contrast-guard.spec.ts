import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test("the scene runtime corrects white text on a yellow fill and the stage titles use theme ink", async ({ page }) => {
  const xml = readFileSync(new URL("../fixtures/explainers/contrast-guard.xml", import.meta.url), "utf8");
  await page.route("**/explainers/theme-midnight-demo.xml*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: `export default ${JSON.stringify(xml)};` }),
  );
  await page.goto("/?file=theme-midnight-demo");
  const viewport = page.locator(".player-viewport");
  await expect(viewport).toHaveAttribute("data-theme", "paper");

  const introTitle = await page.locator(".intro-title").evaluate((el) => getComputedStyle(el).color);
  expect(introTitle).toBe("rgb(28, 27, 25)");

  const scrub = (value: string) =>
    page.locator("#scrub").evaluate((el: HTMLInputElement, v) => {
      el.value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
  await scrub("6");

  const frame = page.frameLocator("iframe.scene-frame");
  const chip = frame.locator("#chip");
  await expect(chip).toBeAttached({ timeout: 30_000 });
  await expect.poll(() => chip.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(28, 27, 25)");
  await expect(frame.locator("#svg-label")).toHaveCSS("fill", "rgb(28, 27, 25)");
  await expect(frame.locator("#plain")).toHaveCSS("color", "rgb(28, 27, 25)");
  expect(await frame.locator("#plain").evaluate((el) => (el as HTMLElement).style.color)).toBe("");

  await scrub("0.2");
  await expect.poll(() => chip.evaluate((el) => (el as HTMLElement).style.color)).toBe("rgb(28, 27, 25)");
  await expect(page.locator(".scene-error:not([hidden])")).toHaveCount(0);
});

test("the contrast guard stays cheap on a 300 element scene", async ({ page }, info) => {
  const cells = Array.from({ length: 150 }, (_v, i) => {
    const x = (i % 15) * 62;
    const y = Math.floor(i / 15) * 50;
    const bg = i % 3 === 0 ? "#ffd60a" : i % 3 === 1 ? "#1c1b19" : "linear-gradient(90deg,#222,#ddd)";
    return `<div class="c" style="position:absolute;left:${x}px;top:${y}px;width:58px;height:44px;background:${bg};color:#fff;font-size:14px"><span>n${i}</span></div>`;
  }).join("");
  const xml = `<item anchor="intro" theme="paper" title="Perf" text="Perf"></item>
<say lang="en-US" title="Perf" text="[Perf](#intro)."/>
<item type="scene" anchor="perf" title="Perf" text="Perf">
<item anchor="s-show" title="Show"/>
<![CDATA[
<div data-composition-id="perf" data-width="960" data-height="540">${cells}</div>
<script>
  const tl = gsap.timeline({ paused: true });
  tl.addLabel("s-show");
  tl.from(".c", { opacity: 0.4, duration: 0.5, stagger: 0.001 });
  window.__timelines["perf"] = tl;
</script>
]]></item>
<say lang="en-US" title="Perf" text="[Perf](#s-show)."/>`;
  await page.route("**/explainers/theme-midnight-demo.xml*", (route) =>
    route.fulfill({ contentType: "text/javascript", body: `export default ${JSON.stringify(xml)};` }),
  );
  await page.goto("/?file=theme-midnight-demo");
  await page.locator("#scrub").evaluate((el: HTMLInputElement) => {
    el.value = "6";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const frame = page.frameLocator("iframe.scene-frame");
  const root = frame.locator("[data-composition-id='perf']");
  await expect(root).toBeAttached({ timeout: 30_000 });
  const stats = await root.evaluate(() => {
    const run = (window as unknown as { __contrastGuard: () => number }).__contrastGuard;
    run();
    const times: number[] = [];
    let fixed = 0;
    for (let i = 0; i < 25; i++) {
      const t0 = performance.now();
      fixed = run();
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return {
      median: times[12],
      max: times[24],
      fixed,
      elements: document.querySelectorAll("[data-composition-id] *").length,
    };
  });
  console.log(
    `contrast guard pass: median ${stats.median.toFixed(2)}ms max ${stats.max.toFixed(2)}ms fixed ${stats.fixed} of ${stats.elements} elements`,
  );
  info.annotations.push({
    type: "guard-ms",
    description: `median=${stats.median.toFixed(2)} max=${stats.max.toFixed(2)}`,
  });
  expect(stats.elements).toBeGreaterThanOrEqual(300);
  expect(stats.fixed).toBeGreaterThan(0);
  expect(stats.median).toBeLessThan(60);
});
