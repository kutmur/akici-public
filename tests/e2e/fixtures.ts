import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

export const ADMIN_ID = "e2e-admin";
export const adminHeaders = { authorization: `Bearer fake:${ADMIN_ID}` };

function e2eOrigin(): string {
  return new URL(test.info().project.use.baseURL ?? "http://localhost:5178").origin;
}

let counter = 0;

export function uniqueUser(prefix = "u"): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}

export function userHeaders(userId: string): Record<string, string> {
  return { authorization: `Bearer fake:${userId}`, "x-turnstile-token": "fake-ok" };
}

export async function signInAs(page: Page, userId: string, opts: { terms?: boolean } = {}): Promise<void> {
  const { terms = true } = opts;
  await page.goto("/");

  await expect(page.getByTestId("landing")).toBeVisible();
  await page.evaluate((id) => localStorage.setItem("akici.fakeUser", id), userId);
  await page.getByTestId("sign-in").click();
  await expect(page.getByTestId("terms-modal")).toBeVisible();
  if (!terms) return;
  await acceptTermsInUi(page);
  await expect(page.getByTestId("terms-modal")).toHaveCount(0);
  await expect(page.getByTestId("prompt-input")).toBeVisible();
  await expectNoBlockingOverlay(page);
}

export async function acceptTermsInUi(page: Page): Promise<void> {
  for (const id of ["terms", "transfer", "adult"]) await page.getByTestId(`terms-check-${id}`).check();
  await page.getByTestId("terms-accept").click();
}

export async function registerUser(
  request: APIRequestContext,
  userId: string,
  origin: string = e2eOrigin(),
): Promise<void> {
  const headers = { authorization: `Bearer fake:${userId}`, origin };
  const config = (await (await request.get("/api/config")).json()) as { termsVersion: string };
  const accepted = await request.post("/api/terms/accept", {
    headers,
    data: { version: config.termsVersion, termsAccepted: true, crossBorderConsent: true, adult: true },
  });
  expect(accepted.status()).toBe(200);
}

export async function signInFast(page: Page, userId: string, opts: { registered?: boolean } = {}): Promise<void> {
  const base = new URL(page.url().startsWith("http") ? page.url() : e2eOrigin());
  if (!opts.registered) await registerUser(page.request, userId, base.origin);
  await page.context().addCookies([{ name: "__session", value: `fake:${userId}`, url: base.origin }]);
  await page.context().addInitScript((id) => localStorage.setItem("akici.fakeUser", id), userId);
  await page.goto("/");
  await expect(page.getByTestId("prompt-input")).toBeVisible();
  await expectNoBlockingOverlay(page);
}

export function endsWithPath(path: string): RegExp {
  return new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
}

export interface ReadyJob {
  id: string;
  slug: string;
}

export async function createPublicJob(request: APIRequestContext, prompt: string): Promise<ReadyJob> {
  const user = uniqueUser("job");
  await registerUser(request, user);
  const res = await request.post("/api/jobs", { headers: userHeaders(user), data: { prompt, language: "tr" } });
  expect(res.status()).toBe(202);
  const id = String(((await res.json()) as { job?: { id?: string } }).job?.id ?? "");
  expect(id).not.toBe("");
  let slug = "";
  await expect
    .poll(
      async () => {
        const r = await request.get(`/api/jobs/${id}`, { headers: userHeaders(user) });
        const job = ((await r.json()) as { job?: { status?: string; slug?: string } }).job;
        slug = job?.slug ?? "";
        return job?.status;
      },
      { timeout: 45_000 },
    )
    .toBe("ready");
  expect(slug).toMatch(/^[A-Za-z0-9_-]+$/);
  await expect
    .poll(async () => {
      const r = await request.get("/api/anlatimlar");
      return ((await r.json()) as { anlatimlar: Array<{ slug: string }> }).anlatimlar.some((a) => a.slug === slug);
    })
    .toBe(true);
  return { id, slug };
}

export async function expectNoBlockingOverlay(page: Page, opts: { allowDialog?: boolean } = {}): Promise<void> {
  const allowDialog = opts.allowDialog ?? false;
  await expect
    .poll(
      () =>
        page.evaluate((allow) => {
          const problems: string[] = [];
          if (getComputedStyle(document.body).pointerEvents === "none") problems.push("body pointer-events none");
          if (!allow) {
            if (document.querySelector("[role=dialog]")) problems.push("open [role=dialog]");
            const portal = document.querySelector("[data-radix-portal]");
            if (portal) problems.push("open [data-radix-portal]");
          }
          const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
          const app = document.querySelector("#app");
          if (!allow && (!hit || !app || !app.contains(hit))) {
            problems.push(`center element outside #app: ${hit ? hit.tagName + "." + String(hit.className) : "none"}`);
          }
          return problems.join("; ");
        }, allowDialog),
      { message: "a blocking overlay is present" },
    )
    .toBe("");
}

export async function expectPlayerLoaded(page: Page): Promise<void> {
  await expect(page.getByTestId("explainer-player")).toBeVisible();
  await expect(page.frameLocator('[data-testid="explainer-player"]').locator("button.play")).toBeVisible({
    timeout: 30_000,
  });
}

export async function forceFinePointer(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) => {
      const list = original(query);
      if (!query.includes("coarse")) return list;
      return new Proxy(list, {
        get: (target, key) => {
          if (key === "matches") return false;
          const value = Reflect.get(target, key) as unknown;
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
    };
  });
}

const GEMINI_MODEL = "gemini-3.6-flash";

export async function pretendGeminiOpenUntilFirstJob(page: Page): Promise<void> {
  let open = true;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/jobs") open = false;
  });
  await page.route("**/api/me", async (route) => {
    if (!open) {
      await route.fallback().catch(() => undefined);
      return;
    }
    const res = await route.fetch().catch(() => null);
    if (!res) return;
    const body = (await res.json()) as {
      llm?: {
        models: Array<{ id: string; available: boolean }>;
        defaultModel: string | null;
        geminiAvailable: boolean;
      };
    };
    if (open && body.llm) {
      body.llm.models = body.llm.models.map((m) => (m.id === GEMINI_MODEL ? { ...m, available: true } : m));
      body.llm.defaultModel = GEMINI_MODEL;
      body.llm.geminiAvailable = true;
    }
    await route.fulfill({ response: res, json: body }).catch(() => undefined);
  });
}

export interface Created {
  id: string;
  slug: string;
}

export async function createReady(request: APIRequestContext, user: string, prompt: string): Promise<Created> {
  await registerUser(request, user);
  const res = await request.post("/api/jobs", { headers: userHeaders(user), data: { prompt, language: "tr" } });
  expect(res.status()).toBe(202);
  const body = (await res.json()) as { job?: { id: string }; slug?: string };
  const id = body.job?.id;
  expect(id).toBeTruthy();
  const jobId = String(id);
  await expect
    .poll(async () => {
      const r = await request.get(`/api/jobs/${jobId}`, { headers: userHeaders(user) });
      return ((await r.json()) as { job?: { status?: string } }).job?.status;
    })
    .toBe("ready");
  let slug = body.slug ?? "";
  if (!slug) {
    const mine = await request.get("/api/jobs/mine", { headers: userHeaders(user) });
    expect(mine.status()).toBe(200);
    const items = ((await mine.json()) as { items: Array<{ id: string; slug: string }> }).items;
    slug = items.find((i) => i.id === jobId)?.slug ?? "";
  }
  expect(slug).toBeTruthy();
  return { id: jobId, slug };
}
