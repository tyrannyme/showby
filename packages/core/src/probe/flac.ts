// FLAC: the length is STREAMINFO's total samples over its sample rate.
import type { Reader, View } from "./bytes.ts";

/** Seconds from a 34-byte STREAMINFO body at `o`, or undefined when not stated. */
export function streamInfoDuration(v: View, o: number): number | undefined {
  const rate = (v.u8(o + 10) << 12) | (v.u8(o + 11) << 4) | (v.u8(o + 12) >> 4);
  const samples = (v.u8(o + 13) & 0x0f) * 2 ** 32 + v.u32(o + 14);
  return rate > 0 && samples > 0 ? samples / rate : undefined;
}

export async function flacDuration(r: Reader, start: number): Promise<number | undefined> {
  const v = await r.read(start, 42);
  if (!v.is(0, "fLaC") || (v.u8(4) & 0x7f) !== 0) return undefined;
  return streamInfoDuration(v, 8);
}
