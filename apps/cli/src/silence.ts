// A sound nobody could hear is refused before it goes up: the person would play it, see a flat
// line and have to say so. Its peak is read from the samples of a plain PCM WAV here, and from
// any other sound by ffmpeg's volumedetect when ffmpeg is installed. Without a way to read it,
// on a decoder error or after a few seconds, the sound goes through unchecked.
import { basename } from "node:path";
import type { Probed } from "@showby/core";
import { EXIT, Exit } from "./context.ts";

/** The loudest a silent sound gets, in dB below full scale. Digital silence reads -91 dB in
 * ffmpeg (-inf in a WAV), encoder and dither noise stays under -70, and a sound made to be heard,
 * even a quiet one, peaks well above -60, a thousandth of full scale. */
export const SILENT_DB = -60;
const TIMEOUT_MS = 10_000;

/** The peak of a plain PCM WAV (8, 16, 24 or 32-bit integers, or 32-bit floats) in dB below full
 * scale, or undefined for one it cannot read. */
export async function wavPeak(path: string): Promise<number | undefined> {
  return readWav(path).catch(() => undefined);
}

async function readWav(path: string): Promise<number | undefined> {
  const file = Bun.file(path);
  const head = new DataView((await file.slice(0, 12).bytes()).buffer);
  const tag = (v: DataView, at: number) =>
    String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  if (head.byteLength < 12 || tag(head, 0) !== "RIFF" || tag(head, 8) !== "WAVE") return undefined;
  let format: { code: number; bits: number } | undefined;
  for (let at = 12; at + 8 <= file.size;) {
    const chunk = new DataView((await file.slice(at, at + 8).bytes()).buffer);
    const size = chunk.getUint32(4, true);
    if (tag(chunk, 0) === "fmt " && size >= 16) {
      const fmt = new DataView(
        (await file.slice(at + 8, at + 8 + Math.min(size, 40)).bytes()).buffer,
      );
      const code = fmt.getUint16(0, true);
      // WAVE_FORMAT_EXTENSIBLE names its format in the first two bytes of its subformat.
      format = {
        code: code === 0xfffe && fmt.byteLength >= 26 ? fmt.getUint16(24, true) : code,
        bits: fmt.getUint16(14, true),
      };
    } else if (tag(chunk, 0) === "data" && format) {
      const { code, bits } = format;
      const width = bits / 8;
      if (!((code === 1 && [8, 16, 24, 32].includes(bits)) || (code === 3 && bits === 32)))
        return undefined;
      const end = Math.min(file.size, at + 8 + size);
      let peak = 0;
      const step = width * 65536;
      for (let from = at + 8; from < end; from += step) {
        const bytes = await file.slice(from, Math.min(end, from + step)).bytes();
        const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let i = 0; i + width <= v.byteLength; i += width) {
          const s =
            code === 3
              ? v.getFloat32(i, true)
              : bits === 8
                ? (v.getUint8(i) - 128) / 128
                : bits === 16
                  ? v.getInt16(i, true) / 32768
                  : bits === 24
                    ? (v.getUint16(i, true) | (v.getInt8(i + 2) << 16)) / 8388608
                    : v.getInt32(i, true) / 2147483648;
          peak = Math.max(peak, Math.abs(s));
        }
      }
      return 20 * Math.log10(peak);
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** The peak ffmpeg's volumedetect reads from the first sound track, or undefined. `decoder` is
 * the command to run, ffmpeg's path by default. */
export async function decodedPeak(
  path: string,
  decoder: string[] | null = ((ffmpeg) => (ffmpeg ? [ffmpeg] : null))(Bun.which("ffmpeg")),
): Promise<number | undefined> {
  if (!decoder) return undefined;
  try {
    const child = Bun.spawn(
      decoder
        .concat(["-hide_banner", "-nostats", "-nostdin", "-i", path])
        .concat(["-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]),
      { stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: TIMEOUT_MS },
    );
    const [said, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    const found = [...said.matchAll(/max_volume: (-?\d+(?:\.\d+)?|-inf) dB/g)].at(-1);
    if (code !== 0 || !found) return undefined;
    return found[1] === "-inf" ? -Infinity : Number(found[1]);
  } catch {
    return undefined;
  }
}

/** Refuses every sound among `paths` whose peak is below SILENT_DB, naming each. */
export async function refuseSilence(
  paths: string[],
  probes: Probed[],
  decoder?: string[] | null,
): Promise<void> {
  const silent: string[] = [];
  for (const [i, path] of paths.entries()) {
    const mime = probes[i]?.mime;
    if (!mime?.startsWith("audio/")) continue;
    const peak =
      (mime === "audio/wav" ? await wavPeak(path) : undefined) ??
      (await decodedPeak(path, decoder));
    if (peak === undefined || peak >= SILENT_DB) continue;
    const name = basename(path);
    silent.push(
      peak === -Infinity
        ? `${name} is silent: every sample in it is zero.`
        : `${name} is silent: nothing in it is louder than ${peak.toFixed(1)} dB.`,
    );
  }
  if (silent.length === 0) return;
  const fix =
    silent.length === 1
      ? "Render it again and play it before you send it."
      : "Render them again and play them before you send them.";
  throw new Exit(EXIT.refused, silent.concat(fix).join("\n"));
}
