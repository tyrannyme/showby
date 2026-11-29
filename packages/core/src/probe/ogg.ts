// Ogg: the first page names the codec; the last page of that stream holds its
// granule position, which is a sample count (or, for Theora, a frame count).
import type { Reader, View } from "./bytes.ts";

/** Big enough to hold the start of the last page: a page is at most 65307 bytes. */
const TAIL = 65536 + 512;

type Codec =
  | { kind: "opus"; preSkip: number }
  | { kind: "vorbis"; rate: number }
  | { kind: "flac"; rate: number }
  | { kind: "theora"; fps: number; shift: number }
  | { kind: "unknown" };

interface First {
  serial: number;
  codec: Codec;
}

function firstPage(v: View): First | undefined {
  if (!v.is(0, "OggS") || v.u8(4) !== 0) return undefined;
  const serial = v.u32(14, true);
  const p = 27 + v.u8(26);
  let codec: Codec = { kind: "unknown" };
  if (v.is(p, "OpusHead")) codec = { kind: "opus", preSkip: v.u16(p + 10, true) };
  else if (v.is(p, "\x01vorbis")) codec = { kind: "vorbis", rate: v.u32(p + 12, true) };
  else if (v.is(p, "\x7fFLAC")) {
    const si = p + 17;
    const rate = (v.u8(si + 10) << 12) | (v.u8(si + 11) << 4) | (v.u8(si + 12) >> 4);
    codec = { kind: "flac", rate };
  } else if (v.is(p, "\x80theora")) {
    const num = v.u32(p + 22);
    const den = v.u32(p + 26);
    const shift = ((v.u8(p + 40) & 0x03) << 3) | (v.u8(p + 41) >> 5);
    codec = { kind: "theora", fps: den ? num / den : 0, shift };
  }
  return { serial, codec };
}

/** The type the first page implies. */
export function oggMime(head: View): string {
  try {
    const kind = firstPage(head)?.codec.kind;
    if (kind === "theora") return "video/ogg";
    if (kind === "opus" || kind === "vorbis" || kind === "flac") return "audio/ogg";
  } catch {
    // Fall through.
  }
  return "application/ogg";
}

export async function oggDuration(r: Reader, head: View): Promise<number | undefined> {
  const first = firstPage(head);
  if (!first || first.codec.kind === "unknown") return undefined;
  const start = Math.max(0, r.size - TAIL);
  const tail = await r.read(start, r.size - start);
  let granule = -1;
  for (let o = tail.length - 27; o >= 0; o--) {
    if (!tail.is(o, "OggS") || tail.u8(o + 4) !== 0) continue;
    if (tail.u32(o + 14, true) !== first.serial) continue;
    if (tail.u32(o + 6) === 0xffffffff && tail.u32(o + 10) === 0xffffffff) continue;
    granule = tail.u64(o + 6, true);
    break;
  }
  if (granule < 0) return undefined;
  const c = first.codec;
  switch (c.kind) {
    case "opus":
      return Math.max(0, granule - c.preSkip) / 48000;
    case "vorbis":
    case "flac":
      return c.rate ? granule / c.rate : undefined;
    case "theora": {
      const frames = Math.floor(granule / 2 ** c.shift) + (granule % 2 ** c.shift);
      return c.fps ? frames / c.fps : undefined;
    }
  }
}
