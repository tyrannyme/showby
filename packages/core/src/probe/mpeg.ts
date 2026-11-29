// MPEG audio (mp3) and ADTS (raw AAC). An mp3's length comes from a Xing, Info or
// VBRI header in its first frame, else from the bitrate and the size. ADTS frames
// carry no total, so the frames in the head chunk give an average to scale by.
import type { Reader, View } from "./bytes.ts";

const BITRATES: Record<string, number[]> = {
  "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES: Record<string, number[]> = {
  "1": [44100, 48000, 32000],
  "2": [22050, 24000, 16000],
  "2.5": [11025, 12000, 8000],
};
const ADTS_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

export interface Frame {
  version: "1" | "2" | "2.5";
  /** Kilobits per second. */
  bitrate: number;
  rate: number;
  mono: boolean;
  samples: number;
  length: number;
}

/** The MPEG audio frame header at `o`, or undefined. Never throws. */
export function mpegFrame(v: View, o: number): Frame | undefined {
  if (o + 4 > v.length || v.u8(o) !== 0xff) return undefined;
  const b1 = v.u8(o + 1);
  const b2 = v.u8(o + 2);
  if ((b1 & 0xe0) !== 0xe0) return undefined;
  const version = (["2.5", "", "2", "1"] as const)[(b1 >> 3) & 3];
  const layer = [0, 3, 2, 1][(b1 >> 1) & 3] ?? 0;
  if (!version || !layer) return undefined;
  const table = version === "1" ? `1-${layer}` : layer === 1 ? "2-1" : "2-2";
  const bitrate = BITRATES[table]?.[b2 >> 4] ?? 0;
  const rate = RATES[version]?.[(b2 >> 2) & 3] ?? 0;
  if (!bitrate || !rate) return undefined;
  const pad = (b2 >> 1) & 1;
  const samples = layer === 1 ? 384 : layer === 3 && version !== "1" ? 576 : 1152;
  const length =
    layer === 1
      ? (Math.floor((12 * bitrate * 1000) / rate) + pad) * 4
      : Math.floor(((samples / 8) * bitrate * 1000) / rate) + pad;
  return { version, bitrate, rate, mono: v.u8(o + 3) >> 6 === 3, samples, length };
}

/** A frame at `o` that is followed by another frame or by the end of `v`. */
export function mpegFrameChecked(v: View, o: number, end: number): Frame | undefined {
  const f = mpegFrame(v, o);
  if (!f) return undefined;
  const next = o + f.length;
  if (next >= end || next + 4 > v.length) return f;
  return mpegFrame(v, next) ? f : undefined;
}

export async function mp3Duration(r: Reader, start: number): Promise<number | undefined> {
  const v = await r.read(start, 65536, 4096);
  const fileEnd = r.size - start;
  let o = 0;
  let f: Frame | undefined;
  for (; o + 4 <= v.length; o++) {
    f = mpegFrameChecked(v, o, fileEnd);
    if (f) break;
  }
  if (!f) return undefined;
  const side = f.version === "1" ? (f.mono ? 17 : 32) : f.mono ? 9 : 17;
  const x = o + 4 + side;
  if ((v.is(x, "Xing") || v.is(x, "Info")) && v.u32(x + 4) & 1) {
    const flags = v.u32(x + 4);
    const frames = v.u32(x + 8);
    let samples = frames * f.samples;
    // A LAME-style tag after the fields gives the encoder delay and padding.
    const tag = x + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
    if (tag + 24 <= v.length && /^[\x20-\x7e]{4}/.test(v.ascii(tag, 4))) {
      const trim = (v.u8(tag + 21) << 4) + (v.u8(tag + 22) >> 4) + (v.u16(tag + 22) & 0xfff);
      if (trim < samples) samples -= trim;
    }
    if (frames > 0) return samples / f.rate;
  }
  if (v.is(o + 36, "VBRI")) {
    const frames = v.u32(o + 36 + 14);
    if (frames > 0) return (frames * f.samples) / f.rate;
  }
  return ((r.size - start - o) * 8) / (f.bitrate * 1000);
}

/** The ADTS frame at `o`: its byte length, sample rate and samples. Never throws. */
export function adtsFrame(
  v: View,
  o: number,
): { length: number; rate: number; samples: number } | undefined {
  if (o + 7 > v.length || v.u8(o) !== 0xff || (v.u8(o + 1) & 0xf6) !== 0xf0) return undefined;
  const rate = ADTS_RATES[(v.u8(o + 2) >> 2) & 0x0f];
  const length = ((v.u8(o + 3) & 3) << 11) | (v.u8(o + 4) << 3) | (v.u8(o + 5) >> 5);
  if (!rate || length < 7) return undefined;
  return { length, rate, samples: 1024 * ((v.u8(o + 6) & 3) + 1) };
}

export async function adtsDuration(r: Reader, start: number): Promise<number | undefined> {
  const v = await r.read(start, 65536, 4096);
  let o = 0;
  let samples = 0;
  let rate = 0;
  for (let f = adtsFrame(v, 0); f && o + f.length <= v.length; f = adtsFrame(v, o)) {
    rate = f.rate;
    samples += f.samples;
    o += f.length;
  }
  if (!rate || !o) return undefined;
  // Exact when the head held every frame; an estimate from their average otherwise.
  const audio = r.size - start;
  return ((samples / rate) * audio) / o;
}
