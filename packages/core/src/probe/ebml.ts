// Matroska and WebM: the length is Segment/Info/Duration in TimecodeScale units.
// Segment children are walked by header until the first Cluster; when Info is not
// among them, the SeekHead says where it is.
import type { Reader, View } from "./bytes.ts";

const EBML = 0x1a45dfa3;
const DOC_TYPE = 0x4282;
const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const SEEK = 0x4dbb;
const SEEK_ID = 0x53ab;
const SEEK_POSITION = 0x53ac;
const INFO = 0x1549a966;
const TIMECODE_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const CODEC_ID = 0x86;
const CLUSTER = 0x1f43b675;

/** Elements whose bodies are read whole are capped at this many bytes. */
const MAX_BODY = 65536;

interface Element {
  id: number;
  /** Bytes taken by the id and the size. */
  header: number;
  /** Body size, or -1 when unknown. */
  size: number;
}

function vint(v: View, o: number, keepMarker: boolean): { value: number; length: number } {
  const first = v.u8(o);
  let length = 1;
  while (length <= 8 && !(first & (0x80 >> (length - 1)))) length++;
  if (length > 8) throw new RangeError("bad vint");
  let value = keepMarker ? first : first & (0xff >> length);
  let ones = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const b = v.u8(o + i);
    if (b !== 0xff) ones = false;
    value = value * 256 + b;
  }
  return { value: !keepMarker && ones ? -1 : value, length };
}

function element(v: View, o: number): Element {
  const id = vint(v, o, true);
  const size = vint(v, o + id.length, false);
  return { id: id.value, header: id.length + size.length, size: size.value };
}

function uint(v: View, o: number, n: number): number {
  let x = 0;
  for (let i = 0; i < n; i++) x = x * 256 + v.u8(o + i);
  return x;
}

/** Visit the children of a body held in memory. Stops quietly at a short read. */
function children(v: View, visit: (e: Element, body: View) => void): void {
  let o = 0;
  while (o < v.length) {
    const e = element(v, o);
    const size = e.size < 0 ? v.length - o - e.header : e.size;
    visit(e, v.sub(o + e.header, size));
    o += e.header + size;
  }
}

function safely(f: () => void): void {
  try {
    f();
  } catch {
    // A short or malformed body: keep what was read before it.
  }
}

interface Matroska {
  docType?: string;
  hasVideo?: boolean;
  /** The first video track's CodecID, such as V_VP9. */
  video?: string;
  duration?: number;
}

/** Fills `out` as it goes, so a malformed file still yields what came before. */
async function readMatroska(r: Reader, head: View, out: Matroska): Promise<void> {
  const header = element(head, 0);
  if (header.id !== EBML || header.size < 0) return;
  safely(() =>
    children(head.sub(header.header, header.size), (e, body) => {
      if (e.id === DOC_TYPE) out.docType = body.ascii(0, body.length).replace(/\0+$/, "");
    }),
  );

  const segAt = header.header + header.size;
  const segHead = await r.read(segAt, 16);
  const seg = element(segHead, 0);
  if (seg.id !== SEGMENT) return;
  const segData = segAt + seg.header;
  const segEnd = seg.size < 0 ? r.size : Math.min(r.size, segData + seg.size);

  let info: View | undefined;
  let tracks: View | undefined;
  const seeks = new Map<number, number>();
  let pos = segData;
  for (let i = 0; i < 64 && pos < segEnd; i++) {
    const e = element(await r.read(pos, 16), 0);
    if (e.id === CLUSTER || e.size < 0) break;
    if (e.id === INFO) info = await r.read(pos + e.header, Math.min(e.size, MAX_BODY));
    else if (e.id === TRACKS) tracks = await r.read(pos + e.header, Math.min(e.size, MAX_BODY));
    else if (e.id === SEEK_HEAD) {
      const body = await r.read(pos + e.header, Math.min(e.size, MAX_BODY));
      safely(() =>
        children(body, (seek, s) => {
          if (seek.id !== SEEK) return;
          let id = 0;
          let at = -1;
          safely(() =>
            children(s, (f, b) => {
              if (f.id === SEEK_ID) id = uint(b, 0, b.length);
              if (f.id === SEEK_POSITION) at = uint(b, 0, b.length);
            }),
          );
          if (id && at >= 0) seeks.set(id, at);
        }),
      );
    }
    if (info && tracks) break;
    pos += e.header + e.size;
  }

  const fetch = async (id: number): Promise<View | undefined> => {
    const at = seeks.get(id);
    if (at === undefined) return undefined;
    const e = element(await r.read(segData + at, 16), 0);
    if (e.id !== id || e.size < 0) return undefined;
    return r.read(segData + at + e.header, Math.min(e.size, MAX_BODY));
  };
  info ??= await fetch(INFO);
  tracks ??= await fetch(TRACKS).catch(() => undefined);

  if (tracks) {
    let video = false;
    safely(() =>
      children(tracks, (entry, body) => {
        if (entry.id !== TRACK_ENTRY) return;
        let isVideo = false;
        let codec: string | undefined;
        children(body, (f, b) => {
          if (f.id === TRACK_TYPE && uint(b, 0, b.length) === 1) isVideo = true;
          if (f.id === CODEC_ID) codec = b.ascii(0, b.length).replace(/\0+$/, "");
        });
        if (isVideo) video = true;
        if (isVideo && codec !== undefined) out.video ??= codec;
      }),
    );
    out.hasVideo = video;
  }

  if (info) {
    let scale = 1_000_000;
    let duration: number | undefined;
    safely(() =>
      children(info, (f, b) => {
        if (f.id === TIMECODE_SCALE) scale = uint(b, 0, b.length);
        if (f.id === DURATION) duration = b.length === 4 ? b.f32(0) : b.f64(0);
      }),
    );
    if (duration !== undefined && duration > 0) out.duration = (duration * scale) / 1e9;
  }
}

export function isEbml(head: View): boolean {
  return head.length >= 4 && head.u32(0) === EBML;
}

export async function matroska(
  r: Reader,
  head: View,
): Promise<{ mime: string; duration?: number; video?: string }> {
  const m: Matroska = {};
  try {
    await readMatroska(r, head, m);
  } catch {
    // Keep the default type below.
  }
  const webm = m.docType === "webm";
  const kind = m.hasVideo === false ? "audio" : "video";
  return {
    mime: webm ? `${kind}/webm` : `${kind}/x-matroska`,
    ...(m.duration === undefined ? {} : { duration: m.duration }),
    ...(m.video === undefined ? {} : { video: m.video }),
  };
}
