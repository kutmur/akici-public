import type { Browser } from "playwright-core";
import type { SceneChecker } from "../types";
import { expectsScenes, sceneSampleTimes, type HookShape } from "./scene-sampling";

const DEFAULT_FRAME_TIMEOUT_MS = 15_000;

export function withDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

export interface PlaywrightSceneCheckerOptions {
  baseUrl: string;
  timeoutMs?: number;
  frameTimeoutMs?: number;

  channel?: string;
}

interface SceneMessage {
  __scene?: boolean;
  type?: string;
  message?: string;
}

export class PlaywrightSceneChecker implements SceneChecker {
  constructor(private readonly opts: PlaywrightSceneCheckerOptions) {}

  async check(jobId: string, signal?: AbortSignal): Promise<string[]> {
    const timeout = this.opts.timeoutMs ?? 20_000;
    const frameTimeout = this.opts.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS;
    let browser: Browser | undefined;
    try {
      const { chromium } = await import("playwright-core");
      signal?.throwIfAborted();
      browser = await chromium.launch({ headless: true, channel: this.opts.channel ?? "chrome" });
      const launched = browser;

      signal?.addEventListener("abort", () => void launched.close().catch(() => {}), { once: true });
      const page = await browser.newPage();
      await page.addInitScript(() => {
        const w = window as unknown as { __sceneMsgs: unknown[] };
        w.__sceneMsgs = [];
        window.addEventListener("message", (e) => {
          const d = e.data as { __scene?: boolean } | null;
          if (d && d.__scene) w.__sceneMsgs.push(d);
        });
      });
      const url = new URL(`?export&job=${encodeURIComponent(jobId)}`, this.opts.baseUrl).href;
      await page.goto(url);
      const appeared = await page
        .waitForFunction(
          () =>
            !!(window as unknown as { __explainer?: unknown }).__explainer ||
            !!document.querySelector("#job-missing, .panel.missing"),
          null,
          { timeout },
        )
        .then(
          () => true,
          () => false,
        );
      if (!appeared) return [`The player did not expose window.__explainer within ${timeout / 1000}s`];
      const missing = await page.evaluate(() => {
        if ((window as unknown as { __explainer?: unknown }).__explainer) return undefined;
        return document.querySelector("#job-missing, .panel.missing")?.textContent?.trim() ?? "";
      });
      if (missing !== undefined) return [`The player could not open the explainer: ${missing.slice(0, 200)}`];

      const hook = (await page.evaluate(() => {
        const h = (window as unknown as { __explainer: HookShape }).__explainer;
        return { duration: h.duration, slides: h.slides, says: h.says };
      })) as HookShape;
      const failures: string[] = [];
      for (const t of sceneSampleTimes(hook)) {
        signal?.throwIfAborted();
        const rendered = await withDeadline(
          page.evaluate(
            (time) =>
              (window as unknown as { __explainer: { renderFrame(t: number): Promise<void> } }).__explainer.renderFrame(
                time,
              ),
            t,
          ),
          frameTimeout,
          `the frame did not render within ${frameTimeout / 1000}s`,
        ).then(
          () => true,
          (e: unknown) => {
            failures.push(`Rendering ${t.toFixed(1)}s failed: ${e instanceof Error ? e.message : String(e)}`);
            return false;
          },
        );
        if (!rendered) continue;
        const visible = await page.$$eval(".scene-error:not([hidden])", (els) =>
          els.map((e) => e.textContent?.trim() ?? "").filter(Boolean),
        );
        for (const text of visible) failures.push(`Scene error at ${t.toFixed(1)}s: ${text}`);
      }
      const msgs = (await page.evaluate(
        () => (window as unknown as { __sceneMsgs: unknown[] }).__sceneMsgs,
      )) as SceneMessage[];
      for (const m of msgs.filter((m) => m.type === "error")) failures.push(`Scene error: ${m.message ?? "unknown"}`);
      if (expectsScenes(hook) && (await page.locator("iframe").count()) === 0)
        failures.push("The explainer has scene slides but no scene iframe was rendered");
      return [...new Set(failures)];
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      return [`Scene check could not run: ${e instanceof Error ? e.message : String(e)}`];
    } finally {
      await browser?.close().catch(() => {});
    }
  }
}
