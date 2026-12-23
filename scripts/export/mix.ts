import type { Pcm } from "../../src/server/tts/wav";

export interface Clip {
  
  at: number;
  pcm: Pcm;
}


export function resample(pcm: Pcm, sampleRate: number): Pcm {
  if (pcm.sampleRate === sampleRate) return pcm;
  const ratio = pcm.sampleRate / sampleRate;
  const out = new Float32Array(Math.floor(pcm.samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio;
    const j = Math.floor(x);
    const a = pcm.samples[j] ?? 0;
    const b = pcm.samples[j + 1] ?? a;
    out[i] = a + (b - a) * (x - j);
  }
  return { sampleRate, samples: out };
}


export function mixClips(clips: Clip[], duration: number, sampleRate: number): Pcm {
  const samples = new Float32Array(Math.max(0, Math.round(duration * sampleRate)));
  for (const clip of clips) {
    const src = resample(clip.pcm, sampleRate).samples;
    const offset = Math.round(clip.at * sampleRate);
    const from = Math.max(0, -offset);
    const to = Math.min(src.length, samples.length - offset);
    for (let i = from; i < to; i++) samples[offset + i] += src[i];
  }
  return { sampleRate, samples };
}
