// Minimal handcrafted files for the probe tests, built in code so the repository
// holds no binary media. Each has just the structure the probe reads.
import type { ProbeSource } from "../../src/probe/index.ts";

export function bytes(...parts: (Uint8Array | number[] | string)[]): Uint8Array {
  const arrays = parts.map((p) =>
    typeof p === "string"
      ? Uint8Array.from(p, (c) => c.charCodeAt(0))
      : p instanceof Uint8Array
        ? p
        : Uint8Array.from(p),
  );
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrays) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

export const u16be = (n: number) => [(n >> 8) & 255, n & 255];
export const u16le = (n: number) => [n & 255, (n >> 8) & 255];
export const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
export const u32le = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
export const u64be = (n: number) => [...u32be(Math.floor(n / 2 ** 32)), ...u32be(n >>> 0)];
export const u64le = (n: number) => [...u32le(n >>> 0), ...u32le(Math.floor(n / 2 ** 32))];
export const zeros = (n: number) => new Uint8Array(n);

/** A source over bytes in memory that counts what is read. */
export function source(data: Uint8Array, name?: string): ProbeSource & { bytesRead: number } {
  const s = {
    name,
    size: data.length,
    bytesRead: 0,
    async read(offset: number, length: number) {
      const b = data.slice(offset, offset + length);
      s.bytesRead += b.length;
      return b;
    },
  };
  return s;
}

/**
 * A source made of pieces at given offsets with zeros between them, so a test can
 * describe a multi-gigabyte file without holding it.
 */
export function sparse(
  size: number,
  pieces: { at: number; data: Uint8Array }[],
): ProbeSource & { bytesRead: number; reads: number } {
  const s = {
    size,
    bytesRead: 0,
    reads: 0,
    async read(offset: number, length: number) {
      s.reads++;
      const end = Math.min(size, offset + length);
      const out = new Uint8Array(Math.max(0, end - offset));
      for (const p of pieces) {
        const from = Math.max(offset, p.at);
        const to = Math.min(end, p.at + p.data.length);
        if (from < to) out.set(p.data.subarray(from - p.at, to - p.at), from - offset);
      }
      s.bytesRead += out.length;
      return out;
    },
  };
  return s;
}

// ISO base media

export function box(type: string, ...payload: (Uint8Array | number[] | string)[]): Uint8Array {
  const body = bytes(...payload);
  return bytes(u32be(8 + body.length), type, body);
}

export function ftyp(major: string, ...compatible: string[]): Uint8Array {
  return box("ftyp", major, u32be(0), ...compatible);
}

export function mvhd(timescale: number, duration: number, version: 0 | 1 = 0): Uint8Array {
  return version === 1
    ? box("mvhd", [1, 0, 0, 0], u64be(0), u64be(0), u32be(timescale), u64be(duration), zeros(80))
    : box("mvhd", [0, 0, 0, 0], u32be(0), u32be(0), u32be(timescale), u32be(duration), zeros(80));
}

// EBML

function ebmlSize(n: number): number[] {
  if (n < 0x7f) return [0x80 | n];
  if (n < 0x3fff) return [0x40 | (n >> 8), n & 255];
  if (n < 0x1fffff) return [0x20 | (n >> 16), (n >> 8) & 255, n & 255];
  return [0x10 | (n >>> 24), (n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function el(id: number, ...payload: (Uint8Array | number[] | string)[]): Uint8Array {
  const body = bytes(...payload);
  const idBytes: number[] = [];
  for (let x = id; x > 0; x = Math.floor(x / 256)) idBytes.unshift(x & 255);
  return bytes(idBytes, ebmlSize(body.length), body);
}

export function f64(n: number): number[] {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, n);
  return [...b];
}

export function f32(n: number): number[] {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, n);
  return [...b];
}

// Ogg

export function oggPage(
  serial: number,
  granule: number,
  packet: Uint8Array,
  bos = false,
): Uint8Array {
  const lacing: number[] = [];
  let n = packet.length;
  while (n >= 255) {
    lacing.push(255);
    n -= 255;
  }
  lacing.push(n);
  return bytes(
    "OggS",
    [0, bos ? 2 : 0],
    granule < 0 ? [255, 255, 255, 255, 255, 255, 255, 255] : u64le(granule),
    u32le(serial),
    u32le(0),
    u32le(0),
    [lacing.length],
    lacing,
    packet,
  );
}

// FLAC STREAMINFO (34 bytes)

export function streamInfo(rate: number, samples: number): Uint8Array {
  const b = zeros(34);
  b[10] = (rate >> 12) & 255;
  b[11] = (rate >> 4) & 255;
  b[12] = ((rate & 15) << 4) | (1 << 1); // stereo, and the top bit of 16 bits per sample
  b[13] = (15 << 4) | (Math.floor(samples / 2 ** 32) & 15);
  b.set(u32be(samples >>> 0), 14);
  return b;
}
