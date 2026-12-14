// Faststart: an MP4 or MOV whose index (moov) comes after its media (mdat) cannot play until a
// browser has fetched or sought to the end, so a phone stalls. Moving moov to the front, and
// shifting the chunk offsets inside it by its size, is what `ffmpeg -movflags +faststart` does:
// the media bytes are copied as they are, with no re-encode.
import { Reader } from "./bytes.ts";
import type { ProbeSource } from "./index.ts";

/** Top-level boxes read at most. A real file has a handful. */
const MAX_TOP = 1024;
/** A moov bigger than this is not read into memory. Hours of video keep it under a few MB. */
const MAX_MOOV = 64 * 1024 ** 2;
/** Boxes on the way down from moov to the chunk offset tables. */
const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl"]);

interface Top {
  type: string;
  offset: number;
  size: number;
}

/**
 * How to rewrite the file: its bytes before `at` (the first mdat), then `moov`, the index with
 * its offsets shifted, then the bytes from `at` to `moovStart`, then those from `moovEnd` on.
 */
export interface FaststartPlan {
  at: number;
  moov: Uint8Array;
  moovStart: number;
  moovEnd: number;
}

/**
 * What `faststart` found: `fast` when moov already comes first (or the file is not an MP4 with
 * both boxes), `plan` to move it, and `stuck` with the reason when it comes last but cannot be
 * moved here.
 */
export type Faststart =
  | { kind: "fast" }
  | { kind: "plan"; plan: FaststartPlan }
  | { kind: "stuck"; reason: string };

async function topBoxes(r: Reader): Promise<Top[] | null> {
  const boxes: Top[] = [];
  for (let offset = 0; offset + 8 <= r.size;) {
    if (boxes.length >= MAX_TOP) return null;
    const h = await r.read(offset, 16, 8);
    if (h.length < 8) return null;
    let size = h.u32(0);
    if (size === 1) {
      if (h.length < 16) return null;
      size = h.u64(8);
    } else if (size === 0) {
      size = r.size - offset;
    }
    if (size < 8 || offset + size > r.size) return null;
    boxes.push({ type: h.ascii(4, 4), offset, size });
    offset += size;
  }
  return boxes;
}

/** Adds `delta` to every chunk offset in [low, high). False when one no longer fits in stco. */
function shiftOffsets(moov: Uint8Array, delta: number, low: number, high: number): boolean {
  const dv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
  const type = (o: number) => String.fromCharCode(...moov.subarray(o + 4, o + 8));
  const walk = (start: number, end: number): boolean => {
    for (let o = start; o + 8 <= end;) {
      let size = dv.getUint32(o);
      let header = 8;
      if (size === 1) {
        size = dv.getUint32(o + 8) * 2 ** 32 + dv.getUint32(o + 12);
        header = 16;
      } else if (size === 0) {
        size = end - o;
      }
      if (size < header || o + size > end) throw new RangeError("a box runs past its parent");
      const t = type(o);
      const body = o + header;
      // A compressed moov (old QuickTime) cannot be patched without inflating it.
      if (t === "cmov") throw new RangeError("its moov is compressed");
      if (CONTAINERS.has(t)) {
        if (!walk(body, o + size)) return false;
      } else if (t === "stco" || t === "co64") {
        // Version and flags, the entry count, then the offsets.
        const count = dv.getUint32(body + 4);
        const wide = t === "co64";
        const step = wide ? 8 : 4;
        if (body + 8 + count * step > o + size) throw new RangeError("a table runs past its box");
        for (let i = 0, e = body + 8; i < count; i++, e += step) {
          const value = wide ? dv.getUint32(e) * 2 ** 32 + dv.getUint32(e + 4) : dv.getUint32(e);
          if (value < low || value >= high) continue;
          const moved = value + delta;
          if (wide) {
            dv.setUint32(e, Math.floor(moved / 2 ** 32));
            dv.setUint32(e + 4, moved % 2 ** 32);
          } else if (moved > 0xffffffff) {
            return false;
          } else {
            dv.setUint32(e, moved);
          }
        }
      }
      o += size;
    }
    return true;
  };
  return walk(0, moov.byteLength);
}

/** Whether an MP4 or MOV's moov comes after its first mdat, and how to move it to the front. */
export async function faststart(source: ProbeSource): Promise<Faststart> {
  const r = new Reader(source);
  const boxes = await topBoxes(r).catch(() => null);
  if (!boxes) return { kind: "fast" };
  const moovAt = boxes.findIndex((b) => b.type === "moov");
  const mdatAt = boxes.findIndex((b) => b.type === "mdat");
  if (moovAt < 0 || mdatAt < 0 || moovAt < mdatAt) return { kind: "fast" };
  const moovBox = boxes[moovAt]!;
  const mdat = boxes[mdatAt]!;
  if (boxes.some((b) => b.type === "moof")) {
    return { kind: "stuck", reason: "it is fragmented (moof boxes)" };
  }
  if (moovBox.size > MAX_MOOV) return { kind: "stuck", reason: "its moov is too big to move" };
  const read = await r.read(moovBox.offset, moovBox.size);
  if (read.length !== moovBox.size) return { kind: "stuck", reason: "its moov could not be read" };
  const moov = read.bytes.slice();
  try {
    // Everything from the first mdat up to moov moves later by moov's size; the rest stays put.
    if (!shiftOffsets(moov, moovBox.size, mdat.offset, moovBox.offset)) {
      return { kind: "stuck", reason: "its offsets would pass 4 GB in a 32-bit table" };
    }
  } catch (error) {
    const compressed = error instanceof RangeError && error.message.includes("compressed");
    return {
      kind: "stuck",
      reason: compressed ? "its moov is compressed" : "its moov is malformed",
    };
  }
  const moovStart = moovBox.offset;
  return {
    kind: "plan",
    plan: { at: mdat.offset, moov, moovStart, moovEnd: moovStart + moovBox.size },
  };
}
