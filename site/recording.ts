// Records the real page on its sample data (`?mock`) being answered, for the
// top of the site: at a desk, a line typed and a key pressed, then the next ask;
// on a phone, a take tapped and an answer tapped, then the next ask. Each is
// encoded as WebM (VP9) and as MP4 (H.264, for Safari), with a WebP poster.
//
//   bun run site/recording.ts
//
// Needs Chrome (or Chromium), ffmpeg with libvpx-vp9 and libopenh264, and
// ImageMagick (`magick`). The build does not need any of them: the recordings
// it writes are committed with the other captures.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { root } from "./assets.ts";
import { launch, type Page, type Viewport } from "./cdp.ts";

const dist = join(root, "packages", "web", "dist");
const out = join(import.meta.dir, "src", "captures");
const work = join(import.meta.dir, ".recording");

/** The desk at a size whose words stay legible when the hero shows it at about 800 px. */
const DESK: Viewport = { width: 1120, height: 700, scale: 2 };
/** A phone, short enough that the take, the question and the answers fill it. */
const PHONE: Viewport = { width: 390, height: 700, scale: 2, mobile: true };

function run(command: string[]): void {
  const result = Bun.spawnSync(command, { cwd: root, stdout: "ignore", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")} failed:\n${result.stderr}`);
}

for (const tool of ["ffmpeg", "magick"]) {
  if (!Bun.which(tool)) throw new Error(`${tool} is needed to encode the recordings.`);
}

run(["bun", "run", "--filter", "@showby/web", "build"]);
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// The page is a single-page app: every path that is not a file gets index.html.
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path.includes("..")) return new Response("No.", { status: 400 });
    const file = Bun.file(join(dist, path));
    if (path !== "/" && (await file.exists())) return new Response(file);
    return new Response(Bun.file(join(dist, "index.html")));
  },
});
const base = `http://127.0.0.1:${server.port}`;

/**
 * Where the first button or link whose text or label matches sits, in CSS
 * pixels; with `lowest`, the one lowest on the screen, such as an answer row.
 */
async function find(page: Page, text: string, lowest = false): Promise<{ x: number; y: number }> {
  const at = await page.eval<{ x: number; y: number } | null>(`(() => {
    const want = ${JSON.stringify(text)};
    const all = [...document.querySelectorAll("button, a")].filter((el) => el.offsetParent);
    if (${lowest}) all.reverse();
    const hit = all.find((el) => el.getAttribute("aria-label") === want)
      ?? all.find((el) => el.innerText.replace(/\\s+/g, " ").trim().startsWith(want));
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!at) throw new Error(`Nothing to press named "${text}".`);
  return at;
}

async function click(page: Page, text: string): Promise<void> {
  const { x, y } = await find(page, text);
  for (const event of ["mousePressed", "mouseReleased"]) {
    const params = { type: event, x, y, button: "left", clickCount: 1 };
    await page.send("Input.dispatchMouseEvent", params);
  }
}

/** A finger on the button for a moment, so its pressed look shows. */
async function tap(page: Page, text: string, lowest = false): Promise<void> {
  const { x, y } = await find(page, text, lowest);
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await Bun.sleep(140);
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** One key, with Alt held when `alt` is set. */
async function key(page: Page, letter: string, alt = false): Promise<void> {
  const code = /^[a-z]$/i.test(letter) ? `Key${letter.toUpperCase()}` : "Slash";
  const keyCode = letter === "/" ? 191 : letter.toUpperCase().charCodeAt(0);
  const modifiers = alt ? 1 : 0;
  const common = { key: letter, code, windowsVirtualKeyCode: keyCode, modifiers };
  await page.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...common,
    ...(alt ? {} : { text: letter }),
  });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
}

async function type(page: Page, text: string): Promise<void> {
  for (const char of text) {
    await page.send("Input.insertText", { text: char });
    await Bun.sleep(45);
  }
}

/**
 * Records the screen while `act` runs, then encodes it at `width` pixels wide.
 * Chrome sends a frame only when the screen changes, so each frame is held
 * until the next one arrives, as long as it was on screen.
 */
async function record(
  page: Page,
  name: string,
  width: number,
  act: () => Promise<void>,
): Promise<void> {
  const frames: { file: string; at: number }[] = [];
  const writes: Promise<unknown>[] = [];
  page.on("Page.screencastFrame", (params) => {
    const file = join(work, `${name}-${String(frames.length).padStart(5, "0")}.jpg`);
    frames.push({ file, at: Date.now() / 1000 });
    writes.push(Bun.write(file, Buffer.from(params.data, "base64")));
    void page.send("Page.screencastFrameAck", { sessionId: params.sessionId });
  });
  // Chrome sends a still screen only when the next change comes, so one
  // pixel, too faint to see, changes on every frame while recording.
  await page.eval(`(() => {
    const tick = document.createElement("div");
    tick.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;pointer-events:none;z-index:9999";
    document.body.append(tick);
    let odd = false;
    const step = () => {
      odd = !odd;
      tick.style.background = odd ? "rgba(0,0,0,0.01)" : "rgba(0,0,0,0.02)";
      requestAnimationFrame(step);
    };
    step();
  })()`);
  await page.send("Page.startScreencast", { format: "jpeg", quality: 95, everyNthFrame: 1 });
  await Bun.sleep(300);
  const from = Date.now() / 1000;
  await act();
  const to = Date.now() / 1000;
  await page.send("Page.stopScreencast");
  await Promise.all(writes);

  // Only the frames inside the act, the first one starting it.
  const kept = frames.filter((frame, i) => frame.at >= from || (frames[i + 1]?.at ?? 0) > from);
  const list = kept
    .map((frame, i) => {
      const start = Math.max(frame.at, from);
      const end = kept[i + 1]?.at ?? to;
      return `file '${frame.file}'\nduration ${Math.max(end - start, 0.001).toFixed(4)}`;
    })
    .join("\n");
  const listFile = join(work, `${name}.txt`);
  await Bun.write(listFile, `${list}\nfile '${kept.at(-1)!.file}'\n`);

  const input = ["-y", "-f", "concat", "-safe", "0", "-i", listFile];
  const scale = `fps=30,scale=${width}:-2:flags=lanczos,format=yuv420p`;
  run([
    "ffmpeg",
    ...input,
    "-vf",
    scale,
    "-c:v",
    "libvpx-vp9",
    "-b:v",
    "0",
    "-crf",
    "40",
    "-row-mt",
    "1",
    "-deadline",
    "good",
    "-cpu-used",
    "1",
    "-an",
    join(out, `${name}.webm`),
  ]);
  run([
    "ffmpeg",
    ...input,
    "-vf",
    scale,
    "-c:v",
    "libopenh264",
    "-b:v",
    "900k",
    "-an",
    "-movflags",
    "+faststart",
    join(out, `${name}.mp4`),
  ]);
  // The poster is the first frame, so nothing jumps when the recording starts.
  run([
    "magick",
    kept[0]!.file,
    "-strip",
    "-resize",
    `${width}x`,
    "-quality",
    "82",
    join(out, `${name}.webp`),
  ]);
  const size = (file: string) => `${(Bun.file(join(out, file)).size / 1024).toFixed(0)} KB`;
  console.log(
    `recorded ${name}: ${(to - from).toFixed(1)} s, webm ${size(`${name}.webm`)}, mp4 ${size(`${name}.mp4`)}, poster ${size(`${name}.webp`)}`,
  );
}

const browser = await launch();
try {
  // A phone: the notifications prompt put away, then ask #142 with its three clips.
  const phone = await browser.open(PHONE);
  await phone.goto(`${base}/?mock`);
  await phone.until(`document.body.innerText.includes("Turn on notifications")`);
  await click(phone, "Not now");
  await phone.until(`!document.body.innerText.includes("Bring back")`, 30000);
  for (let tries = 0; tries < 6; tries++) {
    if (await phone.eval<boolean>(`document.body.innerText.includes("Which intro reads best")`))
      break;
    await click(phone, "Next");
    await Bun.sleep(500);
  }
  await phone.until(`[...document.querySelectorAll("video")].every((v) => v.readyState >= 2)`);
  await click(phone, "Play");
  await Bun.sleep(600);
  await record(phone, "hero-phone", 720, async () => {
    await Bun.sleep(1700);
    await tap(phone, "B Fractal");
    await Bun.sleep(1900);
    await tap(phone, "B Fractal", true);
    await Bun.sleep(2300);
    await tap(phone, "A Ship it", true);
    await Bun.sleep(2100);
  });
  await phone.close();

  // A desk: ask #142, a line typed, B with Alt to send it with Fractal, then the next ask.
  const desk = await browser.open(DESK);
  await desk.goto(`${base}/?mock`);
  await desk.until(`document.body.innerText.includes("#142")`);
  if (await desk.eval<boolean>(`document.body.innerText.includes("Dismiss")`)) {
    await click(desk, "Dismiss");
  }
  await click(desk, "#142");
  await desk.until(`document.querySelectorAll("video").length === 3`);
  await desk.until(`[...document.querySelectorAll("video")].every((v) => v.readyState >= 2)`);
  await click(desk, "Play");
  await Bun.sleep(400);
  await record(desk, "hero-desk", 1680, async () => {
    await Bun.sleep(2200);
    await key(desk, "/");
    await Bun.sleep(250);
    await type(desk, "Calm, and it holds on the logo");
    await Bun.sleep(500);
    await key(desk, "b", true);
    await Bun.sleep(2300);
    await key(desk, "a");
    await Bun.sleep(2100);
  });
  await desk.close();
} finally {
  await browser.close();
  server.stop(true);
  rmSync(work, { recursive: true, force: true });
}
