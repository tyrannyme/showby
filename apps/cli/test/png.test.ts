import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { fullyTransparent } from "../src/png.ts";

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  new DataView(out.buffer).setUint32(0, body.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(body, 8);
  return out; // The CRC is left at zero: the check never reads it.
}

/** A PNG of `pixels` (each a list of samples), every row filtered with `filter`, as encoders do. */
function png(
  width: number,
  pixels: number[][],
  { color = 6, depth = 8, filter = 0, interlace = 0, extra = [] as Uint8Array[] } = {},
): Uint8Array {
  const bpp = (pixels[0]!.length * depth) / 8;
  const raw = pixels.flatMap((p) => p.flatMap((v) => (depth === 16 ? [v >> 8, v & 255] : [v])));
  const stride = width * bpp;
  const height = raw.length / stride;
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(filter);
    for (let i = 0; i < stride; i++) {
      const at = (dy: number, dx: number) =>
        y + dy >= 0 && i + dx >= 0 ? raw[(y + dy) * stride + i + dx]! : 0;
      const [left, up, corner] = [at(0, -bpp), at(-1, 0), at(-1, -bpp)];
      const p = left + up - corner;
      const paeth = [left, up, corner].reduce((best, v) =>
        Math.abs(p - v) < Math.abs(p - best) ? v : best,
      );
      const guess = [0, left, up, (left + up) >> 1, paeth][filter]!;
      rows.push((at(0, 0) - guess) & 255);
    }
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([depth, color, 0, 0, interlace], 8);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    ...extra,
    chunk("IDAT", deflateSync(new Uint8Array(rows))),
    chunk("IEND", new Uint8Array()),
  ];
  return new Uint8Array(Buffer.concat(parts));
}

/** A 4×3 picture of colours, every alpha `alpha`, but the last pixel's `last`. */
const picture = (alpha: number, last = alpha, channels = 4) =>
  Array.from({ length: 12 }, (_, i) => {
    const colour = [(i * 40) & 255, (i * 90) & 255, (i * 7) & 255].slice(0, channels - 1);
    return [...colour, i === 11 ? last : alpha];
  });

describe("a fully transparent PNG", () => {
  test("is found through every row filter, and one visible pixel anywhere makes it visible", () => {
    for (const filter of [0, 1, 2, 3, 4]) {
      expect(fullyTransparent(png(4, picture(0), { filter })), `filter ${filter}`).toBe(true);
      expect(fullyTransparent(png(4, picture(0, 1), { filter })), `filter ${filter}`).toBe(false);
      expect(fullyTransparent(png(4, picture(255), { filter }))).toBe(false);
    }
  });

  test("grey with alpha and 16-bit samples are read; at 16 bits a low byte alone is visible", () => {
    expect(fullyTransparent(png(4, picture(0, 0, 2), { color: 4, filter: 4 }))).toBe(true);
    expect(fullyTransparent(png(4, picture(0, 0), { depth: 16, filter: 1 }))).toBe(true);
    expect(fullyTransparent(png(4, picture(0, 1), { depth: 16, filter: 1 }))).toBe(false);
    expect(fullyTransparent(png(4, picture(0, 256), { depth: 16, filter: 1 }))).toBe(false);
  });

  test("a palette is invisible only when every colour is; no alpha, interlacing or junk is visible", () => {
    const plte = chunk("PLTE", new Uint8Array(6));
    const index = Array.from({ length: 12 }, () => [0]);
    const clear = chunk("tRNS", new Uint8Array([0, 0]));
    const half = chunk("tRNS", new Uint8Array([0]));
    expect(fullyTransparent(png(4, index, { color: 3, extra: [plte, clear] }))).toBe(true);
    expect(fullyTransparent(png(4, index, { color: 3, extra: [plte, half] }))).toBe(false);
    expect(fullyTransparent(png(4, index, { color: 3, extra: [plte] }))).toBe(false);
    const rgb = Array.from({ length: 12 }, () => [0, 0, 0]);
    expect(fullyTransparent(png(4, rgb, { color: 2 }))).toBe(false);
    expect(fullyTransparent(png(4, picture(0), { interlace: 1 }))).toBe(false);
    expect(fullyTransparent(png(4, picture(0)).subarray(0, 60))).toBe(false);
    expect(fullyTransparent(new TextEncoder().encode("not a png at all, but long enough"))).toBe(
      false,
    );
  });
});
