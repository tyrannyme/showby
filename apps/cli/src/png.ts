// Whether a PNG is invisible: alpha 0 in every pixel, as a game screenshot that kept an unused
// framebuffer alpha is. It undoes the row filters only as far as the first visible pixel.
import { inflateSync } from "node:zlib";

/** Larger pictures are not checked: inflating one would take too long and too much memory. */
const MAX_PIXELS = 40_000_000;

/** True only when sure: an interlaced, unusual or malformed PNG counts as visible. */
export function fullyTransparent(png: Uint8Array): boolean {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const ascii = (at: number) => String.fromCharCode(...png.subarray(at, at + 4));
  if (png.length < 33 || view.getUint32(0) !== 0x89504e47 || ascii(12) !== "IHDR") return false;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const [depth, color, , , interlace] = png.subarray(24, 29);
  if (interlace !== 0 || width * height === 0 || width * height > MAX_PIXELS) return false;

  const data: Uint8Array[] = [];
  let palette = 0;
  let alphas: Uint8Array | undefined;
  for (let at = 8; at + 8 <= png.length;) {
    const length = view.getUint32(at);
    const type = ascii(at + 4);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IDAT") data.push(body);
    else if (type === "PLTE") palette = length / 3;
    else if (type === "tRNS") alphas = body;
    else if (type === "IEND") break;
    at += 12 + length;
  }
  // A palette is invisible when every one of its colours is.
  if (color === 3)
    return !!alphas && palette > 0 && alphas.length >= palette && alphas.every((a) => a === 0);
  // Only grey with alpha (4) and colour with alpha (6) carry alpha in each pixel.
  if ((color !== 4 && color !== 6) || (depth !== 8 && depth !== 16)) return false;

  let pixels: Uint8Array;
  try {
    pixels = inflateSync(Buffer.concat(data));
  } catch {
    return false;
  }
  const bpp = ((color === 6 ? 4 : 2) * depth) / 8;
  const stride = width * bpp;
  if (pixels.length < height * (stride + 1)) return false;
  let previous: Uint8Array = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = pixels[y * (stride + 1)]!;
    const row = pixels.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? row[i - bpp]! : 0;
      const up = previous[i]!;
      const corner = i >= bpp ? previous[i - bpp]! : 0;
      row[i] = (row[i]! + predict(filter, left, up, corner)) & 0xff;
    }
    // The alpha is each pixel's last sample: its last byte, or last two at 16 bits.
    for (let i = bpp - 1; i < stride; i += bpp) {
      if (row[i] !== 0 || (depth === 16 && row[i - 1] !== 0)) return false;
    }
    previous = row;
  }
  return true;
}

function predict(filter: number, left: number, up: number, corner: number): number {
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return (left + up) >> 1;
  if (filter === 4) {
    const p = left + up - corner;
    const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
    return pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
  }
  return 0;
}
