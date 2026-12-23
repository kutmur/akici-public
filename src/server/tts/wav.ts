export function wavDuration(buf: Buffer): number {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE")
    throw new Error("Not a WAV file");
  let byteRate = 0;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === "fmt ") byteRate = buf.readUInt32LE(pos + 16);
    if (id === "data") {
      if (!byteRate) throw new Error("WAV data chunk before fmt chunk");
      return Math.min(size, buf.length - pos - 8) / byteRate;
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error("WAV file has no data chunk");
}

export function silentWav(seconds: number, sampleRate = 16000): Buffer {
  const samples = Math.round(seconds * sampleRate);
  const data = samples * 2;
  const buf = Buffer.alloc(44 + data);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + data, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(data, 40);
  return buf;
}

export interface Pcm {
  sampleRate: number;
  samples: Float32Array;
}

export function readWav(buf: Buffer): Pcm {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE")
    throw new Error("Not a WAV file");
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | undefined;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (!fmt) throw new Error("WAV data chunk before fmt chunk");
      if (fmt.format !== 1 || fmt.bits !== 16)
        throw new Error(`Only 16-bit PCM WAV is supported (got format ${fmt.format}, ${fmt.bits}-bit)`);
      const frames = Math.floor(Math.min(size, buf.length - body) / (2 * fmt.channels));
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < fmt.channels; c++) sum += buf.readInt16LE(body + (i * fmt.channels + c) * 2);
        samples[i] = sum / fmt.channels / 32768;
      }
      return { sampleRate: fmt.sampleRate, samples };
    }
    pos = body + size + (size % 2);
  }
  throw new Error("WAV file has no data chunk");
}

export function encodeWav(pcm: Pcm): Buffer;
export function encodeWav(samples: Int16Array, sampleRate: number): Uint8Array;
export function encodeWav(a: Pcm | Int16Array, sampleRate?: number): Buffer | Uint8Array {
  if (a instanceof Int16Array) {
    const rate = sampleRate ?? 48000;
    const buf = silentWav(a.length / rate, rate);
    const header = buf.length - a.length * 2;
    for (let i = 0; i < a.length; i++) buf.writeInt16LE(a[i], header + i * 2);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const buf = silentWav(a.samples.length / a.sampleRate, a.sampleRate);
  for (let i = 0; i < a.samples.length; i++) {
    const v = Math.max(-1, Math.min(1, a.samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

export interface DecodedWav {
  sampleRate: number;

  channels: 1;
  samples: Int16Array;
}

export function decodeWav(bytes: Uint8Array): DecodedWav {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file");
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | undefined;
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = tag(pos);
    const size = dv.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === "fmt ") {
      if (body + 16 > bytes.length) break;
      fmt = {
        format: dv.getUint16(body, true),
        channels: dv.getUint16(body + 2, true),
        sampleRate: dv.getUint32(body + 4, true),
        bits: dv.getUint16(body + 14, true),
      };
    } else if (id === "data") {
      if (!fmt) throw new Error("WAV data chunk before fmt chunk");

      const available = Math.min(size, bytes.length - body);
      if (fmt.bits !== 16 || (fmt.format !== 1 && fmt.format !== 0xfffe) || fmt.channels < 1)
        throw new Error(`Only 16-bit PCM WAV is supported (got format ${fmt.format}, ${fmt.bits}-bit)`);
      const frames = Math.floor(available / (2 * fmt.channels));
      const samples = new Int16Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < fmt.channels; c++) sum += dv.getInt16(body + (i * fmt.channels + c) * 2, true);
        samples[i] = fmt.channels === 1 ? sum : Math.round(sum / fmt.channels);
      }
      return { sampleRate: fmt.sampleRate, channels: 1, samples };
    }
    pos = body + size + (size % 2);
  }
  throw new Error("WAV file has no data chunk");
}

export const FRAME_S = 0.01;

export const TRIM_RELATIVE_THRESHOLD = 0.02;

export const SILENCE_FLOOR_RMS = 8;

export const TRIM_PADDING_S = 0.04;

export const PAUSE_RELATIVE_THRESHOLD = 0.04;

export const MIN_PAUSE_S = 0.12;

function frameRms(samples: Int16Array, frame: number): number[] {
  const out: number[] = [];

  let total = 0;
  for (let i = 0; i < samples.length; i++) total += samples[i];
  const mean = samples.length ? total / samples.length : 0;
  for (let from = 0; from < samples.length; from += frame) {
    const to = Math.min(from + frame, samples.length);
    let sum = 0;
    for (let i = from; i < to; i++) sum += (samples[i] - mean) * (samples[i] - mean);
    out.push(Math.sqrt(sum / (to - from)));
  }
  return out;
}

export interface TrimOptions {
  relativeThreshold?: number;
  floorRms?: number;
  paddingS?: number;
}

export function trimSilence(
  samples: Int16Array,
  sampleRate: number,
  opts: TrimOptions = {},
): { samples: Int16Array; leadS: number; trailS: number; voiced: boolean } {
  const frame = Math.max(1, Math.round(sampleRate * FRAME_S));
  const rms = frameRms(samples, frame);
  const peak = rms.reduce((m, v) => Math.max(m, v), 0);
  const threshold = Math.max(
    peak * (opts.relativeThreshold ?? TRIM_RELATIVE_THRESHOLD),
    opts.floorRms ?? SILENCE_FLOOR_RMS,
  );
  const first = rms.findIndex((v) => v > threshold);
  if (first < 0) return { samples, leadS: 0, trailS: 0, voiced: false };
  let last = rms.length - 1;
  while (last > first && !(rms[last] > threshold)) last--;
  const pad = Math.round(sampleRate * (opts.paddingS ?? TRIM_PADDING_S));
  const start = Math.max(0, first * frame - pad);
  const end = Math.min(samples.length, (last + 1) * frame + pad);
  return {
    samples: samples.slice(start, end),
    leadS: start / sampleRate,
    trailS: (samples.length - end) / sampleRate,
    voiced: true,
  };
}

export interface PauseOptions {
  minPauseS?: number;
  relativeThreshold?: number;
  floorRms?: number;
}

export function findPauses(
  samples: Int16Array,
  sampleRate: number,
  opts: PauseOptions = {},
): Array<{ start: number; end: number }> {
  const frame = Math.max(1, Math.round(sampleRate * FRAME_S));
  const rms = frameRms(samples, frame);
  const peak = rms.reduce((m, v) => Math.max(m, v), 0);
  const threshold = Math.max(
    peak * (opts.relativeThreshold ?? PAUSE_RELATIVE_THRESHOLD),
    opts.floorRms ?? SILENCE_FLOOR_RMS,
  );
  const minFrames = Math.max(1, Math.round((opts.minPauseS ?? MIN_PAUSE_S) / FRAME_S));
  const voiced = rms.map((v) => v > threshold);
  const first = voiced.indexOf(true);
  const last = voiced.lastIndexOf(true);
  const pauses: Array<{ start: number; end: number }> = [];
  if (first < 0) return pauses;
  let runStart = -1;
  for (let i = first; i <= last + 1; i++) {
    const silent = i <= last && !voiced[i];
    if (silent && runStart < 0) runStart = i;
    if (!silent && runStart >= 0) {
      if (i - runStart >= minFrames)
        pauses.push({ start: (runStart * frame) / sampleRate, end: (i * frame) / sampleRate });
      runStart = -1;
    }
  }
  return pauses;
}

export function concatWithGaps(
  clips: Int16Array[],
  sampleRate: number,
  gapS: number,
): { samples: Int16Array; offsets: Array<{ start: number; end: number }> } {
  const gap = Math.round(gapS * sampleRate);
  const total = clips.reduce((n, c) => n + c.length, 0) + gap * Math.max(clips.length - 1, 0);
  const samples = new Int16Array(total);
  const offsets: Array<{ start: number; end: number }> = [];
  let pos = 0;
  clips.forEach((c, i) => {
    samples.set(c, pos);
    offsets.push({ start: pos / sampleRate, end: (pos + c.length) / sampleRate });
    pos += c.length + (i < clips.length - 1 ? gap : 0);
  });
  return { samples, offsets };
}
