// Animated GIF: the length is the sum of the frame delays. Frames are only found by
// walking every block, so this reads the whole file and gives up on large ones.
import type { Reader } from "./bytes.ts";

/** GIFs larger than this get no length. */
export const GIF_MAX_READ = 1 << 20;

export async function gifDuration(r: Reader): Promise<number | undefined> {
  if (r.size > GIF_MAX_READ) return undefined;
  const v = await r.read(0, r.size);
  const skipSubBlocks = (o: number): number => {
    while (o < v.length) {
      const n = v.u8(o);
      o += 1 + n;
      if (n === 0) break;
    }
    return o;
  };
  const packed = v.u8(10);
  let o = 13 + (packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  let frames = 0;
  let centiseconds = 0;
  let delay = 0;
  try {
    while (o < v.length) {
      const block = v.u8(o);
      if (block === 0x3b) break;
      if (block === 0x21) {
        if (v.u8(o + 1) === 0xf9) delay = v.u16(o + 4, true);
        o = skipSubBlocks(o + 2);
      } else if (block === 0x2c) {
        const p = v.u8(o + 9);
        o += 10 + (p & 0x80 ? 3 * 2 ** ((p & 7) + 1) : 0);
        o = skipSubBlocks(o + 1);
        frames++;
        // Browsers show a delay under 2 hundredths as a tenth of a second.
        centiseconds += delay < 2 ? 10 : delay;
        delay = 0;
      } else {
        break;
      }
    }
  } catch {
    // A truncated file: count the frames read so far.
  }
  return frames > 1 ? centiseconds / 100 : undefined;
}
