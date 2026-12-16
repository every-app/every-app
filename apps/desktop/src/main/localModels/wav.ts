// WAV in, the engine's input out: 16 kHz mono float32. The helper sends 16 kHz mono 16-bit WAV
// (TranscriptionServerClient.wav in mac/Sources/HelperCore), which only needs converting; other
// rates and channel counts are mixed down and resampled. No Electron import (tested).

export const ENGINE_SAMPLE_RATE = 16_000;

export class AudioFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AudioFormatError";
  }
}

const PCM = 1;
const IEEE_FLOAT = 3;
const EXTENSIBLE = 0xfffe;

export interface DecodedAudio {
  /** Mono float32 at `sampleRate`, in [-1, 1]. */
  samples: Float32Array;
  sampleRate: number;
}

/** Reads a RIFF/WAVE file: PCM 8/16/24/32-bit or float 32/64-bit, any channel count. */
export function decodeWav(data: Uint8Array): DecodedAudio {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const ascii = (at: number) => String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);
  if (data.byteLength < 12 || ascii(0) !== "RIFF" || ascii(8) !== "WAVE") throw new AudioFormatError("The audio isn't a WAV file. Send 16 kHz WAV.");
  let format: { tag: number; channels: number; rate: number; bits: number } | undefined;
  let offset = 12;
  while (offset + 8 <= data.byteLength) {
    const id = ascii(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      if (size < 16 || body + size > data.byteLength) throw new AudioFormatError("The WAV file's format chunk is cut short.");
      let tag = view.getUint16(body, true);
      if (tag === EXTENSIBLE && size >= 40) tag = view.getUint16(body + 24, true); // the sub-format GUID's first two bytes
      format = { tag, channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    } else if (id === "data") {
      if (!format) throw new AudioFormatError("The WAV file has its audio before its format.");
      // A streamed WAV may say 0 or 0xFFFFFFFF: take what's there.
      const end = size === 0 || size === 0xffffffff ? data.byteLength : Math.min(body + size, data.byteLength);
      return { samples: toMono(view, body, end, format), sampleRate: format.rate };
    }
    offset = body + size + (size & 1);
  }
  throw new AudioFormatError("The WAV file has no audio in it.");
}

function toMono(view: DataView, start: number, end: number, f: { tag: number; channels: number; rate: number; bits: number }): Float32Array {
  if (f.channels < 1 || f.channels > 32) throw new AudioFormatError(`The WAV file says it has ${f.channels} channels.`);
  if (f.rate < 1000 || f.rate > 384_000) throw new AudioFormatError(`The WAV file's sample rate (${f.rate} Hz) isn't usable.`);
  const bytes = f.bits / 8;
  let read: (at: number) => number;
  if (f.tag === PCM && f.bits === 16) read = (at) => view.getInt16(at, true) / 32768;
  else if (f.tag === PCM && f.bits === 8) read = (at) => (view.getUint8(at) - 128) / 128;
  else if (f.tag === PCM && f.bits === 24) read = (at) => ((view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)) / 8388608);
  else if (f.tag === PCM && f.bits === 32) read = (at) => view.getInt32(at, true) / 2147483648;
  else if (f.tag === IEEE_FLOAT && f.bits === 32) read = (at) => view.getFloat32(at, true);
  else if (f.tag === IEEE_FLOAT && f.bits === 64) read = (at) => view.getFloat64(at, true);
  else throw new AudioFormatError(`The WAV file's encoding (format ${f.tag}, ${f.bits}-bit) isn't supported. Send 16-bit PCM.`);
  const frame = bytes * f.channels;
  const frames = Math.floor((end - start) / frame);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < f.channels; c++) sum += read(start + i * frame + c * bytes);
    const v = sum / f.channels;
    // NaN or out-of-range floats would make the engine refuse the whole request.
    out[i] = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
  }
  return out;
}

/** Resamples mono audio to `to` Hz: a windowed-sinc low-pass when going down (so nothing above
 * the new Nyquist folds into speech), then linear interpolation. */
export function resample(samples: Float32Array, from: number, to: number = ENGINE_SAMPLE_RATE): Float32Array {
  if (from === to || samples.length === 0) return samples;
  const source = to < from ? lowPass(samples, (0.5 * to) / from) : samples;
  const ratio = from / to;
  const length = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const at = i * ratio;
    const i0 = Math.floor(at);
    const i1 = Math.min(i0 + 1, source.length - 1);
    const t = at - i0;
    out[i] = source[i0]! * (1 - t) + source[i1]! * t;
  }
  return out;
}

/** A Hann-windowed sinc FIR with cutoff `cutoff` (a fraction of the sample rate, < 0.5). */
function lowPass(samples: Float32Array, cutoff: number): Float32Array {
  const half = 16;
  const taps = new Float32Array(half * 2 + 1);
  let sum = 0;
  for (let k = -half; k <= half; k++) {
    const sinc = k === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * k) / (Math.PI * k);
    const window = 0.5 + 0.5 * Math.cos((Math.PI * k) / (half + 1));
    taps[k + half] = sinc * window;
    sum += sinc * window;
  }
  for (let k = 0; k < taps.length; k++) taps[k]! /= sum;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const j = i + k;
      if (j >= 0 && j < samples.length) acc += samples[j]! * taps[k + half]!;
    }
    out[i] = acc;
  }
  return out;
}

/** A WAV file as the engine takes it: 16 kHz mono float32. */
export function wavToEnginePcm(data: Uint8Array): Float32Array {
  const { samples, sampleRate } = decodeWav(data);
  return resample(samples, sampleRate, ENGINE_SAMPLE_RATE);
}

/** 16-bit mono WAV bytes (tests, and the Settings check). */
export function encodeWav(samples: Float32Array, sampleRate = ENGINE_SAMPLE_RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const write = (at: number, s: string) => {
    for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i);
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, PCM, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), true);
  return out;
}

/** Below this RMS in every 50 ms window there's no speech to hear (about -54 dBFS; the helper's
 * turn detector counts speech from 0.008). */
export const SILENCE_RMS = 0.002;

/** Whether `samples` (16 kHz) never rises above a whisper: models make words up from silence. */
export function isSilent(samples: Float32Array, rate = ENGINE_SAMPLE_RATE, threshold = SILENCE_RMS): boolean {
  const window = Math.max(1, Math.round(rate / 20));
  for (let start = 0; start < samples.length; start += window) {
    const end = Math.min(samples.length, start + window);
    let energy = 0;
    for (let i = start; i < end; i++) energy += samples[i]! * samples[i]!;
    if (Math.sqrt(energy / (end - start)) > threshold) return false;
  }
  return true;
}
