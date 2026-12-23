import gsapSource from "gsap/dist/gsap.min.js?raw";
import { lintExplainer } from "../markup/lint";
import { parseExplainer } from "../markup/parse";
import type { Explainer } from "../markup/types";
import { NarrationClock } from "../player/narration-clock";
import { ExplainerPlayer } from "../player/player";
import { buildTimeline, wordAt, type Timeline } from "../timeline/compile";
import { CachedVoice } from "../timeline/voice";
import { assetFetch, assetUrl, fetchAssetText, getExplainer } from "../web/api/client";
import { h } from "./dom";
import { createPlayedTracker } from "./played-tracker";
import { installExportHook } from "./export-hook";
import { formatClock } from "./format";
import { setupFullscreen } from "./fullscreen";
import { fetchJobArtifacts, fetchJobResult, JOB_ID } from "./home/api";
import { DEFAULT_EXPLAINER, loadExplainerSource, UnknownExplainerError } from "./library";
import type { Route } from "./format";

const back = () => h("p", {}, h("a", { href: "/", target: "_top" }, "← akıcı"));

function missing(text: string): HTMLElement {
  return h("div", { id: "job-missing", lang: "tr" }, back(), h("p", {}, text));
}

export interface PlayerUrls {
  explainerUrl: string;
  manifestUrl: string | null;
  autoplay?: boolean;

  poster?: boolean;
  hostSignal?: boolean;
}

export async function mountPlayerFromUrls(root: HTMLElement, urls: PlayerUrls): Promise<void> {
  const markup = await fetchAssetText(urls.explainerUrl).catch(() => undefined);
  if (markup === undefined) return void root.append(missing("Anlatım bulunamadı."));
  const manifestUrl = urls.manifestUrl ? assetUrl(urls.manifestUrl) : `${import.meta.env.BASE_URL}voice/manifest.json`;
  const route: Extract<Route, { kind: "player" | "export" }> = urls.poster
    ? { kind: "export", job: null, file: null, poster: true }
    : urls.autoplay
      ? { kind: "player", job: null, file: null, autoplay: true }
      : { kind: "player", job: null, file: null };
  await renderPlayer(root, markup, manifestUrl, route, urls.hostSignal === true);
}

async function mountSlug(root: HTMLElement, route: Extract<Route, { kind: "slug" }>): Promise<void> {
  const body: unknown = await getExplainer(route.slug).catch(() => undefined);
  const rec = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (typeof rec.explainerUrl !== "string") return void root.append(missing("Anlatım bulunamadı."));
  const manifestUrl = typeof rec.manifestUrl === "string" ? rec.manifestUrl : null;
  await mountPlayerFromUrls(root, {
    explainerUrl: rec.explainerUrl,
    manifestUrl,
    autoplay: route.autoplay === true,
    poster: route.poster === true,
    hostSignal: true,
  });
}

export async function mountPlayer(root: HTMLElement, route: Exclude<Route, { kind: "home" }>): Promise<void> {
  if (route.kind === "slug") return mountSlug(root, route);
  const { job: jobId } = route;
  const file = route.file || DEFAULT_EXPLAINER;

  let markup: string;
  let manifestUrl = `${import.meta.env.BASE_URL}voice/manifest.json`;
  if (jobId !== null) {
    if (!JOB_ID.test(jobId)) return void root.append(missing("Geçersiz anlatım kimliği."));
    const art = await fetchJobArtifacts(jobId).catch((): { kind: "not-found" } => ({ kind: "not-found" }));
    if (art.kind === "not-ready") return void root.append(missing("Anlatım henüz hazır değil."));
    if (art.kind === "ok") {
      const text = await fetchAssetText(art.artifacts.explainerUrl).catch(() => undefined);
      if (text === undefined) return void root.append(missing("Anlatım bulunamadı."));
      markup = text;
      if (art.artifacts.manifestUrl) manifestUrl = assetUrl(art.artifacts.manifestUrl);
    } else {
      const result = await fetchJobResult(jobId).catch((): { kind: "not-found" } => ({ kind: "not-found" }));
      if (result.kind !== "ok") {
        return void root.append(
          missing(result.kind === "not-ready" ? "Anlatım henüz hazır değil." : "Anlatım bulunamadı."),
        );
      }
      markup = result.xml;
    }
  } else {
    try {
      markup = await loadExplainerSource(file);
    } catch (err) {
      if (!(err instanceof UnknownExplainerError)) throw err;
      return void root.append(missing("Anlatım bulunamadı."));
    }
  }
  await renderPlayer(root, markup, manifestUrl, route);
}

export async function loadSceneToolkit(explainer: Explainer): Promise<string> {
  if (!explainer.slides.some((s) => s.type === "scene")) return "";
  try {
    return (await import("virtual:akici-toolkit")).default;
  } catch (cause) {
    throw new Error("scene toolkit failed to load", { cause });
  }
}

async function renderPlayer(
  root: HTMLElement,
  markup: string,
  manifestUrl: string,
  route: Extract<Route, { kind: "export" | "player" }>,
  hostSignal = false,
): Promise<void> {
  const exportMode = route.kind === "export";
  const explainer = parseExplainer(markup);
  for (const i of lintExplainer(explainer)) console.warn(`[lint ${i.level}] ${i.slide}: ${i.message}`);
  document.title = `${explainer.title} · akıcı`;
  const lang = explainer.slides.flatMap((s) => s.says)[0]?.lang ?? "en";
  const voice = await CachedVoice.load(manifestUrl, assetFetch);
  const timeline = await buildTimeline(explainer, voice);
  const toolkitSource = await loadSceneToolkit(explainer);

  if (exportMode) {
    document.body.classList.add("export-mode");
    root.lang = lang;
    const exportPlayer = new ExplainerPlayer(root, explainer, timeline, { gsapSource, toolkitSource });
    installExportHook(exportPlayer, timeline);
    if ("poster" in route && route.poster) {
      document.body.classList.add("poster-mode");
      await exportPlayer.renderFrame(Math.min(2.5, timeline.duration * 0.15));
      requestAnimationFrame(() => requestAnimationFrame(() => (document.body.dataset.ready = "1")));
    }
    return;
  }

  const stageHost = h("div", { class: "stage-host", lang });
  const playBtn = h("button", { class: "play", type: "button" }, "Oynat");
  const scrub = h("input", {
    type: "range",
    id: "scrub",
    min: "0",
    max: String(timeline.duration),
    step: "0.01",
    value: "0",
    "aria-label": "Konum",
  });
  const clock = h("span", { class: "clock" }, `0:00 / ${formatClock(timeline.duration)}`);
  const hasAudio = voice.stats.voiced > 0;
  const narration = hasAudio ? new NarrationClock(timeline.says) : undefined;
  const muteBtn = h("button", { class: "mute", type: "button", "aria-pressed": "false" }, "Sesi kapat");
  muteBtn.hidden = !hasAudio;
  muteBtn.addEventListener("click", () => {
    if (!narration) return;
    narration.setMuted(!narration.muted);
    muteBtn.textContent = narration.muted ? "Sesi aç" : "Sesi kapat";
    muteBtn.setAttribute("aria-pressed", String(narration.muted));
  });
  const fsBtn = h("button", { class: "fullscreen", type: "button" }, "Tam ekran");
  const box = h(
    "div",
    { class: "watch-box" },
    stageHost,
    h("div", { class: "controls" }, playBtn, scrub, clock, muteBtn, fsBtn),
  );
  const slideList = h("ol", { class: "slide-list" });
  const transcript = h("div", { class: "transcript", lang });

  root.append(
    back(),
    h("h1", { lang }, explainer.title),
    ...(explainer.description ? [h("p", { lang }, explainer.description)] : []),
    box,
    h("h2", {}, "Metin"),
    transcript,
    h("h2", {}, "Bölümler"),
    slideList,
  );

  const player = new ExplainerPlayer(stageHost, explainer, timeline, { gsapSource, toolkitSource, clock: narration });
  box.style.setProperty("--stage-fill", player.el.style.getPropertyValue("--stage"));
  installExportHook(player, timeline);
  setupFullscreen(box, fsBtn);

  const slideItems = timeline.slides.map((track) => {
    const btn = h("button", { type: "button", class: "link", lang }, track.slide.title);
    btn.addEventListener("click", () => player.seek(track.start + 0.001));
    const li = h("li", {}, btn);
    slideList.append(li);
    return li;
  });
  const wordEls = buildTranscript(transcript, timeline, (t) => player.seek(t));

  let lastWord: HTMLElement | null = null;
  let lastSlide = -1;
  player.onTime((t) => {
    if (document.activeElement !== scrub) scrub.value = String(t);
    clock.textContent = `${formatClock(t)} / ${formatClock(timeline.duration)}`;
    const w = wordAt(timeline, t);
    const el = w ? wordEls[w.say][w.word] : null;
    if (el !== lastWord) {
      lastWord?.classList.remove("now");
      el?.classList.add("now");
      lastWord = el;
      if (el) {
        const top = el.offsetTop,
          bottom = top + el.offsetHeight;
        if (top < transcript.scrollTop + 24 || bottom > transcript.scrollTop + transcript.clientHeight - 24) {
          transcript.scrollTop = top - transcript.clientHeight / 3;
        }
      }
    }
    if (player.slideIndex !== lastSlide) {
      slideItems[lastSlide]?.classList.remove("is-current");
      slideItems[player.slideIndex]?.classList.add("is-current");
      lastSlide = player.slideIndex;
    }
  });
  player.onState(() => {
    playBtn.textContent = player.playing ? "Duraklat" : "Oynat";
  });
  if (hostSignal && window.parent !== window) installHostSignal(player, timeline.duration);

  if ("autoplay" in route && route.autoplay) {
    if (navigator.userActivation?.hasBeenActive === false) {
      const tap = h("button", { class: "tap-to-play", type: "button", "aria-label": "Oynat" }, "\u25B6");
      tap.style.cssText =
        "position:absolute;inset:0;margin:auto;width:88px;height:88px;border-radius:50%;border:1px solid rgba(236,231,222,.25);background:rgba(20,20,20,.5);backdrop-filter:blur(14px);color:#ece7de;font-size:28px;cursor:pointer;z-index:5";
      stageHost.style.position = "relative";
      stageHost.append(tap);
      tap.addEventListener("click", () => {
        tap.remove();
        player.play();
      });
    } else {
      player.play();
    }
  }

  const startAt = Number(new URLSearchParams(location.search).get("t"));
  if (startAt > 0) player.seek(startAt);

  playBtn.addEventListener("click", () => player.toggle());
  scrub.addEventListener("input", () => player.seek(Number(scrub.value)));
  document.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" && (e.target as HTMLInputElement).type !== "range") return;
    if (tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === " " && tag !== "BUTTON") {
      e.preventDefault();
      player.toggle();
    }
    if (e.key === "ArrowRight" && tag !== "INPUT") player.seek(player.time + 5);
    if (e.key === "ArrowLeft" && tag !== "INPUT") player.seek(player.time - 5);
  });
}

function installHostSignal(player: ExplainerPlayer, durationS: number): void {
  const tracker = createPlayedTracker(durationS);
  const post = (event: "progress" | "paused" | "ended"): void => {
    window.parent.postMessage({ type: "akici:player", event, playedS: tracker.playedS, durationS }, location.origin);
  };
  player.onTime((t) => {
    if (tracker.tick(t, player.playing, performance.now())) {
      tracker.markProgress();
      post("progress");
    }
  });
  player.onState(() => {
    const event = tracker.state(player.playing, player.time);
    if (event) post(event);
  });
}

function buildTranscript(host: HTMLElement, timeline: Timeline, seek: (t: number) => void): HTMLElement[][] {
  return timeline.says.map((say) => {
    const p = h("p", { class: "say" });
    const els = say.words.map((w) => {
      const span = h("span", { class: "w" }, w.text);
      span.addEventListener("click", () => seek(w.start));
      p.append(span, " ");
      return span;
    });
    host.append(p);
    return els;
  });
}
