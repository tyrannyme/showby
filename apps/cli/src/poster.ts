// A clip's still, sent beside it so the page's thumbnail never loads the clip. It is made by
// ffmpeg when ffmpeg is installed; without it, or when it cannot read the clip, the clip goes
// without one and the page shows no thumbnail.
import { POSTER_MAX_BYTES } from "@showby/protocol";

/** Wide enough to lead a block of the FYI list, or a thumbnail's width when that is too heavy; a
 * narrower clip keeps its width. */
const WIDTHS = [960, 320];
const TIMEOUT_MS = 15_000;

export async function makePoster(
  path: string,
  ffmpeg: string | null = Bun.which("ffmpeg"),
): Promise<Uint8Array | null> {
  if (!ffmpeg) return null;
  // Half a second in, past a fade from black; a clip shorter than that gives its first frame.
  for (const at of ["0.5", "0"]) {
    for (const width of WIDTHS) {
      // One frame, scaled down, as a JPEG on stdout.
      const still = await run(
        [ffmpeg, "-v", "error", "-nostdin", "-ss", at, "-i", path, "-frames:v", "1"].concat([
          "-vf",
          `scale='min(${width},iw)':-1`,
          "-c:v",
          "mjpeg",
          "-q:v",
          "5",
          "-f",
          "image2pipe",
          "-",
        ]),
      );
      if (!still || still.length === 0) break;
      if (still.length <= POSTER_MAX_BYTES) return still;
    }
  }
  return null;
}

async function run(command: string[]): Promise<Uint8Array | null> {
  try {
    const child = Bun.spawn(command, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: TIMEOUT_MS,
    });
    const [bytes, code] = await Promise.all([new Response(child.stdout).bytes(), child.exited]);
    return code === 0 ? bytes : null;
  } catch {
    return null;
  }
}
