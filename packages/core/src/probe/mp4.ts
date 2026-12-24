// ISO base media (mp4, mov, m4a): the length is in moov/mvhd. moov may sit after
// a large mdat, so top-level boxes are walked by reading only their headers.
import type { Reader, View } from "./bytes.ts";

/** The type for an ftyp box at the start of the file, or undefined. */
export function mp4Mime(head: View): string | undefined {
  if (!head.is(4, "ftyp")) return undefined;
  const size = Math.min(head.length, head.u32(0));
  const brands: string[] = [];
  for (let o = 8; o + 4 <= size; o += o === 8 ? 8 : 4) brands.push(head.ascii(o, 4));
  const major = brands[0] ?? "";
  if (major === "avif" || major === "avis" || brands.includes("avif")) return "image/avif";
  if (["heic", "heix", "mif1", "msf1"].includes(major)) return "image/heic";
  if (major === "qt  ") return "video/quicktime";
  if (["M4A ", "M4B ", "M4P ", "F4A ", "F4B "].includes(major)) return "audio/mp4";
  return "video/mp4";
}

/** QuickTime files from old tools may start with a box other than ftyp. */
export function isBareMov(head: View): boolean {
  return ["moov", "mdat", "wide", "pnot"].some((t) => head.is(4, t)) && head.u32(0) >= 8;
}

/** Box headers one probe reads at most; each may be a ranged request to object storage. */
const MAX_BOXES = 64;

interface Box {
  offset: number;
  header: number;
  size: number;
}

async function findBox(
  r: Reader,
  budget: { left: number },
  start: number,
  end: number,
  type: string,
): Promise<Box | null> {
  let offset = start;
  for (; budget.left > 0 && offset + 8 <= end; budget.left--) {
    const h = await r.read(offset, 16);
    if (h.length < 8) return null;
    let size = h.u32(0);
    let header = 8;
    if (size === 1) {
      if (h.length < 16) return null;
      size = h.u64(8);
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header) return null;
    if (h.is(4, type)) return { offset, header, size: Math.min(size, end - offset) };
    offset += size;
  }
  return null;
}

/** The first video track: its sample entry type (avc1, hvc1, vp09, av01, mp4v…), from
 * moov/trak/mdia/minf/stbl/stsd, an H.264 one's profile, and its display size, from the track header (tkhd). */
export async function mp4VideoTrack(
  r: Reader,
): Promise<{ codec: string; profile?: number; width?: number; height?: number } | undefined> {
  const budget = { left: MAX_BOXES };
  const moov = await findBox(r, budget, 0, r.size, "moov");
  if (!moov) return undefined;
  const inside = (box: Box) => [box.offset + box.header, box.offset + box.size] as const;
  const end = moov.offset + moov.size;
  for (let at = moov.offset + moov.header; at < end;) {
    const trak = await findBox(r, budget, at, end, "trak");
    if (!trak) return undefined;
    at = trak.offset + trak.size;
    const mdia = await findBox(r, budget, ...inside(trak), "mdia");
    const hdlr = mdia && (await findBox(r, budget, ...inside(mdia), "hdlr"));
    // version and flags, pre_defined, then the handler type.
    if (!hdlr || !(await r.read(hdlr.offset + hdlr.header + 8, 4)).is(0, "vide")) continue;
    const minf = await findBox(r, budget, ...inside(mdia), "minf");
    const stbl = minf && (await findBox(r, budget, ...inside(minf), "stbl"));
    const stsd = stbl && (await findBox(r, budget, ...inside(stbl), "stsd"));
    if (!stsd) return undefined;
    // version and flags, the entry count, then the first entry's size and type.
    const entry = await r.read(stsd.offset + stsd.header + 8, 8);
    if (entry.length !== 8) return undefined;
    const track: { codec: string; profile?: number; width?: number; height?: number } = {
      codec: entry.ascii(4, 4),
    };
    if (track.codec.startsWith("avc")) {
      // Past a video sample entry's fixed 86 bytes; avcC is its version, then the profile.
      const from = stsd.offset + stsd.header + 8;
      const avcC = await findBox(r, budget, from + 86, from + entry.u32(0), "avcC");
      const config = avcC && (await r.read(avcC.offset + avcC.header, 2));
      if (config?.length === 2) track.profile = config.u8(1);
    }
    const tkhd = await findBox(r, budget, ...inside(trak), "tkhd");
    if (tkhd) {
      // After the times, ids, layer, volume and matrix: width and height in 16.16 fixed point.
      const h = await r.read(tkhd.offset + tkhd.header, 96);
      const at = h.length > 0 && h.u8(0) === 1 ? 88 : 76;
      if (h.length >= at + 8) {
        const width = Math.round(h.u32(at) / 65536);
        const height = Math.round(h.u32(at + 4) / 65536);
        if (width > 0 && height > 0) Object.assign(track, { width, height });
      }
    }
    return track;
  }
  return undefined;
}

export async function mp4Duration(r: Reader): Promise<number | undefined> {
  // Past the budget the length is unknown, as for a file with no moov.
  const budget = { left: MAX_BOXES };
  const moov = await findBox(r, budget, 0, r.size, "moov");
  if (!moov) return undefined;
  const start = moov.offset + moov.header;
  const end = moov.offset + moov.size;
  const mvhd = await findBox(r, budget, start, end, "mvhd");
  if (!mvhd) return undefined;
  const v = await r.read(mvhd.offset + mvhd.header, 32);
  const long = v.u8(0) === 1;
  const timescale = v.u32(long ? 20 : 12);
  let duration = long ? v.u64(24) : v.u32(16);
  const unknown = long
    ? v.u32(24) === 0xffffffff && v.u32(28) === 0xffffffff
    : duration === 0xffffffff;
  if (unknown || duration === 0) {
    // A fragmented file may carry its length in moov/mvex/mehd instead.
    duration = 0;
    const mvex = await findBox(r, budget, start, end, "mvex");
    const mehd =
      mvex &&
      (await findBox(r, budget, mvex.offset + mvex.header, mvex.offset + mvex.size, "mehd"));
    if (mehd) {
      const m = await r.read(mehd.offset + mehd.header, 12);
      duration = m.u8(0) === 1 ? m.u64(4) : m.u32(4);
    }
  }
  return timescale > 0 && duration > 0 ? duration / timescale : undefined;
}
