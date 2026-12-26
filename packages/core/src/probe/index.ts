// The media probe: a file's type from its first bytes, and for clips and sounds
// its length in seconds, parsed from the container. Standard JavaScript only, so
// it runs on Bun and in a Worker; reads go through `ProbeSource.read`, which may
// be a ranged request to object storage, so it reads a head chunk and then seeks.
import { Reader, View } from "./bytes.ts";
import { isEbml, matroska } from "./ebml.ts";
import { flacDuration } from "./flac.ts";
import { gifDuration } from "./gif.ts";
import { adtsDuration, adtsFrame, mp3Duration, mpegFrameChecked } from "./mpeg.ts";
import { isBareMov, mp4Duration, mp4Mime, mp4VideoTrack } from "./mp4.ts";
import { oggDuration, oggMime } from "./ogg.ts";
import { wavDuration } from "./riff.ts";

export interface ProbeSource {
  name?: string;
  size: number;
  /** Read `length` bytes from `offset`. May return fewer at the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** The first read. Most containers keep everything the probe needs inside it. */
const HEAD = 65536;

/** A longer length is a corrupt header, not a real file: it is treated as unknown. */
const MAX_SECONDS = 7 * 24 * 60 * 60;

const BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  m4a: "audio/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mka: "audio/x-matroska",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  ogv: "video/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  bmp: "image/bmp",
  html: "text/html",
  htm: "text/html",
  pdf: "application/pdf",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  json: "application/json",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  zip: "application/zip",
  wasm: "application/wasm",
};

/** The type for a file name's extension, or undefined. */
export function mimeFromName(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot < name.lastIndexOf("/")) return undefined;
  return BY_EXTENSION[name.slice(dot + 1).toLowerCase()];
}

const DURATIONS = {
  mp4: (r: Reader) => mp4Duration(r),
  wav: (r: Reader) => wavDuration(r),
  mp3: (r: Reader, _head: View, start: number) => mp3Duration(r, start),
  aac: (r: Reader, _head: View, start: number) => adtsDuration(r, start),
  flac: (r: Reader, _head: View, start: number) => flacDuration(r, start),
  ogg: (r: Reader, head: View) => oggDuration(r, head),
  gif: (r: Reader) => gifDuration(r),
};

type Kind = keyof typeof DURATIONS | "ebml" | "still" | "text" | "none";

interface Sniffed {
  kind: Kind;
  mime?: string;
  /** Where the audio starts, after any ID3 tag. */
  start: number;
}

/** The size of an ID3v2 tag at `o`, or 0. */
function id3Size(v: View, o: number): number {
  if (!v.is(o, "ID3") || o + 10 > v.length) return 0;
  const size = (v.u8(o + 6) << 21) | (v.u8(o + 7) << 14) | (v.u8(o + 8) << 7) | v.u8(o + 9);
  return 10 + size + (v.u8(o + 5) & 0x10 ? 10 : 0);
}

function sniffText(v: View): string | undefined {
  const o = v.is(0, "\xef\xbb\xbf") ? 3 : 0;
  const text = v
    .ascii(o, Math.min(v.length - o, 4096))
    .trimStart()
    .toLowerCase();
  if (!text.startsWith("<")) return undefined;
  if (/^<!doctype html|^<html[\s>]/.test(text)) return "text/html";
  if (/<svg[\s>]/.test(text) && !/<html[\s>]/.test(text)) return "image/svg+xml";
  if (/<(html|head|body)[\s>]/.test(text)) return "text/html";
  return undefined;
}

const at = (mime: string, kind: Kind = "still"): Sniffed => ({ kind, mime, start: 0 });

async function sniff(r: Reader, head: View): Promise<Sniffed> {
  if (head.length < 4) return { kind: "none", start: 0 };

  const ftyp = mp4Mime(head);
  if (ftyp) return at(ftyp, ftyp.startsWith("image/") ? "still" : "mp4");
  if (isEbml(head)) return { kind: "ebml", start: 0 };
  if (head.is(0, "RIFF") && head.is(8, "WAVE")) return at("audio/wav", "wav");
  if (head.is(0, "RF64") && head.is(8, "WAVE")) return at("audio/wav", "wav");
  if (head.is(0, "RIFF") && head.is(8, "WEBP")) return at("image/webp");
  if (head.is(0, "OggS")) return at(oggMime(head), "ogg");
  if (head.is(0, "fLaC")) return at("audio/flac", "flac");
  if (head.is(0, "\x89PNG\r\n\x1a\n")) return at("image/png");
  if (head.is(0, "\xff\xd8\xff")) return at("image/jpeg");
  if (head.is(0, "GIF87a") || head.is(0, "GIF89a")) return at("image/gif", "gif");
  if (head.is(0, "%PDF-")) return at("application/pdf");
  if (head.is(0, "glTF")) return at("model/gltf-binary");
  if (head.is(0, "\0asm")) return at("application/wasm");

  // Audio after an ID3 tag, or bare frames. The tag may be larger than the head.
  const tag = id3Size(head, 0);
  const audio = tag ? await r.read(tag, 64) : head;
  if (tag && audio.is(0, "fLaC")) return { kind: "flac", mime: "audio/flac", start: tag };
  if (adtsFrame(audio, 0)) return { kind: "aac", mime: "audio/aac", start: tag };
  if (tag || mpegFrameChecked(head, 0, r.size)) {
    return { kind: "mp3", mime: "audio/mpeg", start: tag };
  }

  if (isBareMov(head)) return at("video/quicktime", "mp4");
  const text = sniffText(head);
  if (text) return at(text, "text");
  return { kind: "none", start: 0 };
}

/** A picture's pixels from its header: PNG, GIF, WebP, or a JPEG's frame within the first read. */
function stillSize(v: View, mime: string | undefined): { width?: number; height?: number } {
  try {
    if (mime === "image/png") return { width: v.u32(16), height: v.u32(20) };
    if (mime === "image/gif") return { width: v.u16(6, true), height: v.u16(8, true) };
    if (mime === "image/webp") {
      if (v.is(12, "VP8X")) {
        const u24 = (o: number) => v.u8(o) | (v.u8(o + 1) << 8) | (v.u8(o + 2) << 16);
        return { width: u24(24) + 1, height: u24(27) + 1 };
      }
      if (v.is(12, "VP8L")) {
        const bits = v.u32(21, true);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (v.is(12, "VP8 "))
        return { width: v.u16(26, true) & 0x3fff, height: v.u16(28, true) & 0x3fff };
    }
    if (mime === "image/jpeg") {
      for (let o = 2; o + 9 < v.length; o += 2 + v.u16(o + 2)) {
        const marker = v.u8(o + 1);
        // Start of frame: any SOFn but DHT (C4), JPG (C8) and DAC (CC).
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { width: v.u16(o + 7), height: v.u16(o + 5) };
        }
      }
    }
  } catch {
    // A short or odd header: the size is not known.
  }
  return {};
}

async function duration(r: Reader, head: View, s: Sniffed): Promise<number | undefined> {
  return DURATIONS[s.kind as keyof typeof DURATIONS]?.(r, head, s.start);
}

/** What a probe found. `video` is the first video track's codec as its container names it:
 * an MP4 sample entry (`avc1`, `mp4v`) or a Matroska CodecID (`V_VP9`). */
export interface Probed {
  mime?: string;
  duration?: number;
  video?: string;
  /** An H.264 video's profile, where the container says it (MP4 and MOV). */
  profile?: number;
  /** The video's display size, where the container says it (MP4 and MOV), or a picture's pixels. */
  width?: number;
  height?: number;
}

/** Sniff the type from the bytes (falling back to the name) and read the length when the format has one. Never throws on a malformed file: return what is known. */
export async function probe(source: ProbeSource): Promise<Probed> {
  const byName = source.name ? mimeFromName(source.name) : undefined;
  let mime: string | undefined;
  let seconds: number | undefined;
  let video: string | undefined;
  let profile: number | undefined;
  let size: { width?: number; height?: number } = {};
  try {
    const r = new Reader(source);
    const head = await r.read(0, HEAD);
    const s = await sniff(r, head);
    mime = s.mime;
    if (s.kind === "still" || s.kind === "gif") size = stillSize(head, mime);
    if (s.kind === "ebml") {
      const m = await matroska(r, head);
      mime = m.mime;
      seconds = m.duration;
      video = m.video;
    } else {
      // An mp4 with a generic brand may still be a sound: trust an .m4a name.
      if (mime === "video/mp4" && byName === "audio/mp4") mime = byName;
      seconds = await duration(r, head, s).catch(() => undefined);
      if (s.kind === "mp4") {
        const track = await mp4VideoTrack(r).catch(() => undefined);
        video = track?.codec;
        profile = track?.profile;
        if (track?.width && track.height) size = { width: track.width, height: track.height };
      }
    }
  } catch {
    // Unreadable or malformed: keep what is known.
  }
  mime ??= byName;
  const out: Probed = {};
  if (mime) out.mime = mime;
  if (video) out.video = video;
  if (profile !== undefined) out.profile = profile;
  if (size.width && size.height) Object.assign(out, size);
  if (seconds !== undefined && seconds > 0 && seconds <= MAX_SECONDS) out.duration = seconds;
  return out;
}
