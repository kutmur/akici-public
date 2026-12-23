import { expect, test, type Page } from "@playwright/test";
import {
  createPublicJob,
  endsWithPath,
  expectPlayerLoaded,
  expectNoBlockingOverlay,
  signInFast,
  uniqueUser,
} from "./fixtures";

const failedJob = {
  id: "failed-job-1",
  input: { prompt: "Hash tabloları", language: "tr" },
  status: "failed",
  createdAt: 1_767_225_600_000,
  updatedAt: 1_767_225_605_000,
  error: { stage: "tts", code: "TTS_UNAVAILABLE", message: "TTS down" },
};

async function mockFailing(page: Page) {
  const posts: unknown[] = [];
  await page.route("**/api/jobs**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      posts.push(req.postDataJSON());
      return route.fulfill({ status: 202, json: { job: { ...failedJob, status: "queued", error: undefined } } });
    }
    if (new URL(req.url()).pathname.endsWith("/events")) {
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `: connected\n\nevent: job\ndata: ${JSON.stringify({ job: failedJob })}\n\n`,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "x" } } });
  });
  return posts;
}

test("home -> progress -> player with title, stage and transcript", async ({ page }) => {
  const play = page.getByRole("link", { name: /^(Oynat|Play)$/ });
  await signInFast(page, uniqueUser());
  await expect(page.getByTestId("submit-button")).toBeDisabled();
  await page.getByTestId("prompt-input").fill("Hash tabloları nasıl çalışır?");

  const sawProgress = page.waitForFunction(
    () => document.querySelector('[data-testid="progress-status"]')?.getAttribute("data-status") || false,
    undefined,
    { polling: "raf" },
  );
  await page.getByTestId("submit-button").click();

  expect(await (await sawProgress).jsonValue()).toMatch(/^[a-z_]+$/);
  await expect(play).toBeVisible();
  await expect(play).toHaveAttribute("href", /^\/a\/[A-Za-z0-9_-]+$/);
  const slug = ((await play.getAttribute("href")) ?? "").slice("/a/".length);

  await play.click();
  await page.waitForURL(endsWithPath(`/a/${slug}`));
  await expectPlayerLoaded(page);
  const mine = (await (await page.request.get("/api/jobs/mine")).json()) as {
    items: Array<{ id: string; slug: string }>;
  };
  const jobId = mine.items.find((i) => i.slug === slug)?.id ?? "";
  expect(jobId).not.toBe("");

  await page.goto(`/?job=${jobId}`);
  await expect(page.locator(".stage-host")).toBeVisible();
  await expect(page.locator("#app > h1")).not.toBeEmpty();
  await expect(page.getByRole("heading", { name: "Metin" })).toBeVisible();
  await expect(page.locator(".transcript .say").first()).toBeVisible();
  await expect(page.getByRole("link", { name: "← akıcı" })).toHaveAttribute("href", "/");

  const art = (await (await page.request.get(`/api/jobs/${jobId}/artifacts`)).json()) as {
    explainerUrl: string;
    manifestUrl: string;
  };
  expect(art.manifestUrl).toMatch(/^\/files\/jobs\/.+\/voice-manifest\.json$/);
  const manifest = await page.request.get(art.manifestUrl);
  expect(manifest.status()).toBe(200);
  const entries = Object.values(((await manifest.json()) as { entries: Record<string, { audio: string }> }).entries);
  expect(entries.length).toBeGreaterThan(0);
  expect((await page.request.get(entries[0]!.audio)).status()).toBe(200);

  await page.goto(`/?export&job=${jobId}`);
  await page.waitForFunction(() => window.__explainer !== undefined);
  expect(await page.evaluate(() => window.__explainer!.duration)).toBeGreaterThan(0);
});

test("progress panel shows the running stage while a job is in flight", async ({ page }) => {
  const running = { ...failedJob, id: "running-job-1", status: "tts", error: undefined };
  await page.route("**/api/jobs**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      return route.fulfill({ status: 202, json: { job: { ...running, status: "queued" } } });
    }
    if (new URL(req.url()).pathname.endsWith("/events")) {
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `: connected\n\nevent: job\ndata: ${JSON.stringify({ job: running })}\n\n`,
      });
    }
    return route.continue();
  });
  await signInFast(page, uniqueUser());
  await page.getByTestId("prompt-input").fill("Hash tabloları");
  await page.getByTestId("submit-button").click();
  await expect(page.getByTestId("progress-status")).toBeVisible();
  await expect(page.getByTestId("progress-status")).toHaveAttribute("data-status", /^(queued|tts)$/);
});

test("cancel button stops a running job and shows the refund message", async ({ page }) => {
  const running = { ...failedJob, id: "cancel-job-1", status: "tts", error: undefined };
  const cancelled = { ...failedJob, id: "cancel-job-1", error: { stage: "tts", code: "cancelled", message: "x" } };
  let cancelPosts = 0;
  await page.route("**/api/jobs**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && path.endsWith("/cancel")) {
      cancelPosts++;
      return route.fulfill({ status: 202, json: { job: cancelled } });
    }
    if (req.method() === "POST") return route.fulfill({ status: 202, json: { job: { ...running, status: "queued" } } });
    const job = cancelPosts > 0 ? cancelled : running;
    if (path.endsWith("/events")) {
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `: connected\n\nevent: job\ndata: ${JSON.stringify({ job })}\n\n`,
      });
    }
    return route.fulfill({ status: 200, json: { job } });
  });
  await signInFast(page, uniqueUser());
  await page.getByTestId("prompt-input").fill("Hash tabloları");
  await page.getByTestId("submit-button").click();
  await expect(page.getByTestId("progress-status")).toBeVisible();
  await page.getByTestId("cancel-button").click();
  await expect(page.getByTestId("job-cancelled")).toBeVisible();
  await expectNoBlockingOverlay(page);
  await expect(page.getByTestId("job-cancelled")).toContainText("Hakkın iade edildi");
  await expect(page.getByTestId("job-error")).toHaveCount(0);
  await expect(page.getByTestId("retry-button")).toHaveCount(0);
  expect(cancelPosts).toBe(1);
});

test("home: the play link lands on /a/<slug> even when /api/jobs/mine is slow", async ({ page }) => {
  await page.route("**/api/jobs/mine**", async (route) => {
    await new Promise((r) => setTimeout(r, 10_000));
    await route.continue().catch(() => undefined);
  });
  const play = page.getByRole("link", { name: /^(Oynat|Play)$/ });
  await signInFast(page, uniqueUser());
  await page.getByTestId("prompt-input").fill("Yavaş bağlantıda oynat bağlantısı");
  const firstHref = page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="gen-play"]');
      return el ? (el.getAttribute("href") ?? "pending") : false;
    },
    undefined,
    { polling: "raf" },
  );
  await page.getByTestId("submit-button").click();
  expect(await (await firstHref).jsonValue()).toMatch(/^(pending|\/a\/[A-Za-z0-9_-]+)$/);
  await expect(play).toHaveAttribute("href", /^\/a\/[A-Za-z0-9_-]+$/, { timeout: 6_000 });
  const href = (await play.getAttribute("href")) ?? "";
  await play.click();
  await page.waitForURL(endsWithPath(href));
  await expectPlayerLoaded(page);
});

test("home: a missing slug keeps the play link pending, then offers a retry that recovers", async ({ page }) => {
  const job = { ...failedJob, id: "slugless-job-1", status: "ready", error: undefined, result: { name: "Hash" } };
  let lookupsWork = false;
  await page.route("**/api/jobs**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST") return route.fulfill({ status: 202, json: { job: { ...job, status: "queued" } } });
    if (path.endsWith("/events")) {
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `: connected\n\nevent: job\ndata: ${JSON.stringify({ job })}\n\n`,
      });
    }
    if (path.endsWith("/mine")) {
      if (!lookupsWork) return route.fulfill({ status: 503, json: { error: { code: "X", message: "x" } } });
      return route.fulfill({
        status: 200,
        json: { items: [{ id: job.id, slug: "recovered_slug" }], nextCursor: null },
      });
    }
    if (path === `/api/jobs/${job.id}`) return route.fulfill({ status: 200, json: { job } });
    return route.continue();
  });
  await signInFast(page, uniqueUser());
  await page.getByTestId("prompt-input").fill("Hash tabloları");
  await page.getByTestId("submit-button").click();
  const pending = page.getByTestId("gen-play");
  await expect(pending).toHaveAttribute("data-state", "pending");
  expect(await pending.getAttribute("href")).toBeNull();
  const retry = page.getByTestId("gen-play-retry");
  await expect(retry).toBeVisible({ timeout: 20_000 });
  await expect(retry).toHaveText(/Bağlantıyı yeniden dene|Retry link/);
  lookupsWork = true;
  await retry.click();
  await expect(page.getByTestId("gen-play")).toHaveAttribute("href", "/a/recovered_slug");
  await expect(retry).toHaveCount(0);
});

test("signed out: the landing shows the public library and an explainer links to the player", async ({
  page,
  request,
}) => {
  test.slow();
  const { slug: jobSlug } = await createPublicJob(request, `Kütüphane bağlantısı ${Date.now()}`);
  await page.goto("/");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByTestId("prompt-input")).toHaveCount(0);
  const link = page.locator(`[data-testid="library-item"][href="/a/${jobSlug}"]`);
  await expect(link).toBeVisible();
  await link.click();
  await page.waitForURL(endsWithPath(`/a/${jobSlug}`));
  await expectPlayerLoaded(page);
  const text = await page.frameLocator('[data-testid="explainer-player"]').locator("body").innerText();
  for (const bad of ["Markup check", "Voice:", "MVP"]) expect(text).not.toContain(bad);
});

test("credits pill shows the quota and is not interactive", async ({ page }) => {
  await signInFast(page, uniqueUser());
  const pill = page.getByTestId("credits-pill");
  await expect(pill).toContainText(/\d+/);
  expect(await pill.evaluate((el) => el.closest("a, button"))).toBeNull();
  await pill.click();
  expect(new URL(page.url()).pathname).toBe("/");
  expect(new URL(page.url()).search).toBe("");
});

test("/credits no longer renders a payments page", async ({ page }) => {
  await signInFast(page, uniqueUser());
  await page.goto("/credits");
  await expect(page.getByTestId("prompt-input")).toBeVisible();
  const text = await page.locator("body").innerText();
  expect(text).not.toMatch(/x402|USDC/i);
});

test("fullscreen: button toggles, label changes, Escape/click exits", async ({ page, request }) => {
  test.slow();
  const { id: jobId } = await createPublicJob(request, `Tam ekran testi ${Date.now()}`);
  await page.goto(`/?job=${jobId}`);
  const btn = page.getByRole("button", { name: "Tam ekran", exact: true });
  await btn.click();
  const isFs = () =>
    page.evaluate(() => !!document.fullscreenElement || !!document.querySelector(".is-pseudo-fullscreen"));
  await expect.poll(isFs).toBe(true);
  const exitBtn = page.getByRole("button", { name: "Tam ekrandan çık" });
  await expect(exitBtn).toBeVisible();
  await exitBtn.click();
  await expect.poll(isFs).toBe(false);
  await expect(page.getByRole("button", { name: "Tam ekran", exact: true })).toBeVisible();
});

test("failure: plain sentence, retry resubmits the same input", async ({ page }) => {
  const posts = await mockFailing(page);
  await signInFast(page, uniqueUser());
  const pill = page.getByTestId("credits-pill");
  await expect(pill).toContainText(/\d+/);
  const before = await pill.innerText();
  await page.getByTestId("prompt-input").fill("Hash tabloları");
  await page.getByTestId("submit-button").click();
  await expect(page.getByTestId("job-error")).toHaveText(/Bir şeyler ters gitti|Something went wrong/);

  expect(await pill.innerText()).toBe(before);
  const text = await page.locator("body").innerText();
  for (const bad of ["LLM_", "TTS_", "Aşama"]) expect(text).not.toContain(bad);
  expect(posts[0]).toEqual({ prompt: "Hash tabloları", language: "auto", voice: "ece", model: "gemini-3.6-flash" });
  await page.getByTestId("retry-button").click();

  await expect(page.getByTestId("prompt-input")).toHaveValue("Hash tabloları");
  await page.getByTestId("submit-button").click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]).toEqual({ prompt: "Hash tabloları", language: "auto", voice: "ece", model: "gemini-3.6-flash" });
});

test("player: not-ready and invalid ids show one sentence and a way home", async ({ page }) => {
  await page.route("**/api/jobs/*/result", (route) =>
    route.fulfill({ status: 409, json: { error: { code: "NOT_READY", message: "not ready" } } }),
  );
  await page.goto("/?job=some-job");
  await expect(page.locator("#job-missing")).toContainText("Anlatım henüz hazır değil");
  await expect(page.locator("#job-missing a")).toHaveAttribute("href", "/");
  await expect(page.locator(".stage-host")).toHaveCount(0);

  let hit = false;
  page.on("request", (r) => {
    if (r.url().includes("/result")) hit = true;
  });
  await page.goto("/?job=..%2Fetc");
  await expect(page.locator("#job-missing")).toContainText("Geçersiz");
  expect(hit).toBe(false);
});

test("studio.html redirects to the home page, keeping ?job=", async ({ page }) => {
  await page.goto("/studio.html?job=x");
  await page.waitForURL("**/?job=x");
  await page.goto("/studio.html");
  await page.waitForURL((u) => u.pathname === "/" && u.search === "");
});
