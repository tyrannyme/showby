// Byte access for the probe. A View reads numbers out of a byte slice and throws
// RangeError past its end; a Reader fetches slices of the source and keeps them,
// so many small reads near each other cost one round trip.
import type { ProbeSource } from "./index.ts";

/** The smallest read sent to the source. Box and element headers are tiny. */
const MIN_READ = 4096;

export class View {
  readonly bytes: Uint8Array;
  private readonly dv: DataView;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length(): number {
    return this.bytes.byteLength;
  }

  u8(o: number): number {
    return this.dv.getUint8(o);
  }

  u16(o: number, le = false): number {
    return this.dv.getUint16(o, le);
  }

  u32(o: number, le = false): number {
    return this.dv.getUint32(o, le);
  }

  /** An unsigned 64-bit number. Exact up to 2^53. */
  u64(o: number, le = false): number {
    const a = this.dv.getUint32(o, le);
    const b = this.dv.getUint32(o + 4, le);
    return le ? b * 2 ** 32 + a : a * 2 ** 32 + b;
  }

  f32(o: number): number {
    return this.dv.getFloat32(o);
  }

  f64(o: number): number {
    return this.dv.getFloat64(o);
  }

  /** `n` bytes as Latin-1 text. Throws when they run past the end. */
  ascii(o: number, n: number): string {
    if (o < 0 || o + n > this.length) throw new RangeError("past the end");
    let s = "";
    for (let i = 0; i < n; i++) s += String.fromCharCode(this.dv.getUint8(o + i));
    return s;
  }

  /** True when the bytes at `o` spell `text`. Never throws. */
  is(o: number, text: string): boolean {
    if (o < 0 || o + text.length > this.length) return false;
    for (let i = 0; i < text.length; i++) {
      if (this.dv.getUint8(o + i) !== text.charCodeAt(i)) return false;
    }
    return true;
  }

  sub(o: number, n = this.length - o): View {
    const start = Math.max(0, Math.min(o, this.length));
    return new View(this.bytes.subarray(start, Math.min(this.length, start + Math.max(0, n))));
  }
}

export class Reader {
  readonly size: number;
  private readonly src: ProbeSource;
  private readonly chunks: { offset: number; bytes: Uint8Array }[] = [];

  constructor(src: ProbeSource) {
    this.src = src;
    this.size = Math.max(0, Math.floor(src.size || 0));
  }

  /**
   * Up to `length` bytes from `offset`; fewer at the end of the file. With
   * `atLeast`, a kept slice holding that many bytes from `offset` is enough.
   */
  async read(offset: number, length: number, atLeast = length): Promise<View> {
    offset = Math.floor(offset);
    length = Math.min(Math.floor(length), this.size - offset);
    if (!(offset >= 0) || !(length > 0)) return new View(new Uint8Array(0));
    const need = Math.min(atLeast, length);
    let prefix: Uint8Array | undefined;
    for (const c of this.chunks) {
      const end = c.offset + c.bytes.byteLength;
      if (offset < c.offset || offset >= end) continue;
      const kept = c.bytes.subarray(offset - c.offset, Math.min(end, offset + length) - c.offset);
      if (kept.byteLength >= need) return new View(kept);
      if (!prefix || kept.byteLength > prefix.byteLength) prefix = kept;
    }
    // Fetch only what is not kept already.
    const from = offset + (prefix?.byteLength ?? 0);
    const want = Math.min(Math.max(offset + length - from, MIN_READ), this.size - from);
    const bytes = await this.src.read(from, want);
    this.chunks.push({ offset: from, bytes });
    const fresh = bytes.subarray(0, Math.min(offset + length - from, bytes.byteLength));
    if (!prefix) return new View(fresh);
    const joined = new Uint8Array(prefix.byteLength + fresh.byteLength);
    joined.set(prefix);
    joined.set(fresh, prefix.byteLength);
    return new View(joined);
  }
}
