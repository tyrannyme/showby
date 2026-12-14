// Clips made ready for a phone before they are uploaded: an MP4 or MOV whose index (moov) sits
// at the end is rewritten with it at the front, losslessly, and a clip whose bitrate is far above
// what a phone needs is named with the ffmpeg line that makes a lighter one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { faststart, type Probed } from "@showby/core";
import { line, type Out } from "./context.ts";

/** Containers whose index may sit after the media. */
const ISO = new Set(["video/mp4", "video/quicktime", "audio/mp4"]);

/** What a phone plays without stalling, by the video's short side: the ceiling in Mbit/s, and
 * the video bitrate to suggest instead. */
export function phoneRate(width: number, height: number): { limit: number; target: string } {
  const side = Math.min(width, height);
  if (side <= 480) return { limit: 2, target: "1M" };
  if (side <= 720) return { limit: 3, target: "2M" };
  if (side <= 1080) return { limit: 6, target: "4M" };
  return { limit: 12, target: "8M" };
}

/** The warning for a clip heavier than a phone needs, or undefined. */
export function bitrateWarning(name: string, bytes: number, probed: Probed): string | undefined {
  const { width, height, duration } = probed;
  if (!probed.mime?.startsWith("video/") || !width || !height || !duration) return undefined;
  const mbits = (bytes * 8) / duration / 1e6;
  const { limit, target } = phoneRate(width, height);
  if (mbits <= limit) return undefined;
  const stem = name.replace(/\.[^.]+$/, "");
  return [
    `warning: ${name} is ${mbits.toFixed(1)} Mbit/s for ${width}×${height} video, over the ${limit} Mbit/s a phone needs, so it may stall while it plays. It is sent as it is. Next time encode it lighter, such as:`,
    `  ffmpeg -i ${name} -c:v libopenh264 -b:v ${target} -pix_fmt yuv420p -movflags +faststart ${stem}-phone.mp4   (or -c:v libx264)`,
  ].join("\n");
}

/**
 * The paths to upload: each MP4, MOV or M4A whose index comes after its media is copied to a
 * temporary file of the same name with the index moved to the front. `done` removes the copies.
 */
export async function readyClips(
  paths: string[],
  probes: Probed[],
  err: Out,
): Promise<{ paths: string[]; done: () => void }> {
  const made: string[] = [];
  const out: string[] = [];
  for (const [i, path] of paths.entries()) {
    const name = basename(path);
    const file = Bun.file(path);
    if (!ISO.has(probes[i]?.mime ?? "")) {
      out.push(path);
      continue;
    }
    const found = await faststart({
      size: file.size,
      read: async (offset, length) => file.slice(offset, offset + length).bytes(),
    });
    if (found.kind === "fast") {
      out.push(path);
      continue;
    }
    if (found.kind === "stuck") {
      line(
        err,
        `warning: ${name} keeps its index (moov) at the end, so a phone must fetch the end before it plays, and it cannot be moved here: ${found.reason}. Next time write it with the index first, such as:`,
        `  ffmpeg -i ${name} -c copy -movflags +faststart ${name.replace(/(\.[^.]+)?$/, "-fast$1")}`,
      );
      out.push(path);
      continue;
    }
    const dir = mkdtempSync(join(tmpdir(), "showby-clip-"));
    made.push(dir);
    const copy = join(dir, name);
    const { at, moov, moovStart, moovEnd } = found.plan;
    const writer = Bun.file(copy).writer();
    for (const part of [file.slice(0, at), moov, file.slice(at, moovStart), file.slice(moovEnd)]) {
      if (part instanceof Uint8Array) {
        writer.write(part);
        continue;
      }
      for await (const chunk of part.stream()) writer.write(chunk);
    }
    await writer.end();
    line(
      err,
      `Moved the index (moov) of ${name} to the front, so it plays while it loads; nothing was re-encoded.`,
    );
    out.push(copy);
  }
  return {
    paths: out,
    done: () => {
      for (const dir of made) rmSync(dir, { recursive: true, force: true });
    },
  };
}
