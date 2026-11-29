// WAV: the length is the data chunk's size over the fmt chunk's byte rate.
import type { Reader } from "./bytes.ts";

export async function wavDuration(r: Reader): Promise<number | undefined> {
  let byteRate: number | undefined;
  let data: number | undefined;
  let pos = 12;
  for (
    let i = 0;
    i < 64 && pos + 8 <= r.size && (byteRate === undefined || data === undefined);
    i++
  ) {
    const h = await r.read(pos, 24);
    const size = h.u32(4, true);
    if (h.is(0, "fmt ")) byteRate = h.u32(16, true);
    if (h.is(0, "data")) {
      // A streamed or RF64 file may not know its data size: take the rest of the file.
      const rest = r.size - (pos + 8);
      data = size === 0xffffffff ? rest : Math.min(size, rest);
    }
    pos += 8 + size + (size & 1);
  }
  return byteRate && data !== undefined ? data / byteRate : undefined;
}
